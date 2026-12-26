// `izzy-ds build` (spec §9.3: build writes generated files, and nothing else). Every registered generator for the
// repo's role runs first, against the disk as it is, and every refusal happens then:
// - a path outside the repo or not repo-relative POSIX;
// - two generators claiming one path, or one path a directory of another;
// - an invalid on-disk registry;
// - an output that can't be written, or an orphan that can't be removed (a symlink anywhere between the root and the
//   file, the file a directory, a file where a directory must go).
// Only then is anything written, each file atomically through writeFileSafe, and the orphans removed through
// removeFileSafe. The build never writes or removes through a symlink, not even one that stays inside the repo. The
// registry that lists the orphans is committed, so a pull request can forge it: an orphan is removed only when its real
// path lies in the output folder (`tokens-dist/`), it carries the kit's marker and, where tokens-dist/artifact.json recorded a digest
// for it, its bytes still hash to that digest (pass 5 U1-2); any other listed one is reported, never
// removed (findOrphans). The DESIGN.md mirrors are never removed (tokens/design-md/mirror.ts).
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '../core/config.js';
import { loadRegistry, parseRegistry, REGISTRY_PATH, RegistryError, type Registry } from '../core/registry.js';
import { isRepoPath, readBytesCapped, readTextCapped, removeFileSafe, resolveInside, sha256, UnsafePathError, writeFileSafe } from '../core/safe-fs.js';
import type { GeneratedFile, Generator } from '../core/seams.js';
import { KIT_OUTPUT_MARKER } from '../tokens/aliases.js';
import { assertMirrorsWritable } from '../tokens/design-md/mirror.js';
import { renderRegistry } from '../tokens/registry-build.js';
import { BuildError } from './build-error.js';
import { generators } from './generators.js';
import { OUTPUT_DIR } from '../core/layout.js';
import { byCodePoint } from '../core/order.js';
import { ARTIFACT_PATH, parseArtifact } from '../lifecycle/home/artifact.js';
import { MAX_HOME_FILE_BYTES } from '../lifecycle/home/limits.js';
import { DIST_ALIAS_WHY, isDistCaseAlias } from '../lifecycle/plan/run.js';

export { BuildError } from './build-error.js';

const q = (s: string) => JSON.stringify(s);
const codeOf = (err: unknown): unknown => (err as NodeJS.ErrnoException | null)?.code;
const isMissing = (err: unknown) => codeOf(err) === 'ENOENT' || codeOf(err) === 'ENOTDIR';

// The entry itself (never what a symlink points to), or null when it doesn't exist. Bigint, so (dev, ino) is exact.
async function entry(root: string, rel: string) {
  try {
    return await lstat(path.join(root, rel), { bigint: true });
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}
const identity = (st: { dev: bigint; ino: bigint }) => `${st.dev}:${st.ino}`;

// Every directory above `rel`, outermost first: 'a/b/c' → ['a', 'a/b'].
const ancestors = (rel: string) => rel.split('/').slice(0, -1).map((_, i, segs) => segs.slice(0, i + 1).join('/'));

// One name as a case-insensitive or Unicode-normalising filesystem (APFS and NTFS by default) sees it: NFC, then a
// full case fold. JavaScript has no case-fold primitive, so lower → upper → lower stands in for it: it merges what
// full folding merges (U+00DF and U+1E9E with "ss", the Kelvin sign with "k", final with medial sigma, the fi ligature
// with "fi"), and errs towards merging more (dotless i with i), which only refuses more. The last NFC re-composes
// what the folding split.
export const fold = (p: string) => p.normalize('NFC').toLowerCase().toUpperCase().toLowerCase().normalize('NFC');

// Role `both` runs every generator; `home` and `consumer` those whose roles (default ['home']) include the role.
export const runsFor = (g: Generator, role: Config['role']) => role === 'both' || (g.roles ?? ['home']).includes(role);

// Codex re-check 4 T4-10. Invariant: the build never writes the package's own files (packageDir's package.json, its
// lockfiles, anything under its node_modules/): generateAll refuses a generator that returns one, so planning, which
// asks about every file already in tokens-dist/ when the token source is only planned, leaves them out (a packageDir under
// tokens-dist/, say tokens-dist/web, keeps its manifest and lockfile there).
const PACKAGE_FILES = new Set(['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock']);
// Compared folded, as a case-insensitive or normalising file system compares names.
export function isPackageFile(config: Pick<Config, 'packageDir'>, rel: string): boolean {
  const dir = config.packageDir === '.' ? '' : fold(`${config.packageDir}/`);
  const name = fold(rel);
  if (!name.startsWith(dir)) return false;
  const below = name.slice(dir.length);
  return PACKAGE_FILES.has(below) || below.startsWith('node_modules/');
}

/**
 * Every file the generators for `config.role` produce, in generator order. Throws BuildError, naming the generators,
 * for a path that isn't repo-relative POSIX or resolves outside `root`, for a path two generators (or one, twice)
 * return, and for a path that another returned path needs as a directory (`tokens-dist/x` and `tokens-dist/x/y`). Paths are
 * compared after NFC and case folding too (`tokens-dist/x.css` and `tokens-dist/X.css`, `tokens-dist/x` and `tokens-dist/X/y`): on a
 * case-insensitive or normalising filesystem they would overwrite each other. Writes nothing. Every generator's preflight
 * runs before the first one generates.
 */
export async function generateAll(root: string, config: Config, gens: readonly Generator[] = generators): Promise<GeneratedFile[]> {
  const out: GeneratedFile[] = [];
  const owners = new Map<string, string>(); // path → the generator that returned it
  type First = { generator: string; path: string };
  const files = new Map<string, First>(); // folded path → the first returned path with that fold
  const dirs = new Map<string, First>(); // folded directory above a returned path → the first path below it
  const who = (a: string, b: string) => (a === b ? `generator ${q(b)} returns` : `generators ${q(a)} and ${q(b)} return`);
  for (const g of gens) if (runsFor(g, config.role)) await g.preflight?.(root, config);
  for (const g of gens) {
    if (!runsFor(g, config.role)) continue;
    for (const f of await g.generate(root, config, { preflighted: true })) {
      const rel = f.path;
      const where = { generator: g.name, path: String(rel) };
      if (!isRepoPath(rel))
        throw new BuildError(`generator ${q(g.name)} returned ${q(String(rel))}, which is not a repo-relative POSIX path`, where);
      const other = owners.get(rel);
      if (other !== undefined)
        throw new BuildError(
          other === g.name ? `generator ${q(g.name)} returned ${q(rel)} twice` : `generators ${q(other)} and ${q(g.name)} both return ${q(rel)}`,
          where,
        );
      const key = fold(rel);
      const same = files.get(key);
      if (same !== undefined)
        throw new BuildError(
          `${who(same.generator, g.name)} ${q(same.path)} and ${q(rel)}, which name one file on a case-insensitive or ` +
            'Unicode-normalising filesystem',
          where,
        );
      const above = ancestors(rel).map(fold).find((dir) => files.has(dir));
      const clash = dirs.get(key) ?? (above === undefined ? undefined : files.get(above));
      if (clash !== undefined) {
        const literal = clash.path.startsWith(`${rel}/`) || rel.startsWith(`${clash.path}/`);
        throw new BuildError(
          `${who(clash.generator, g.name)} ${q(clash.path)} and ${q(rel)}; one path can't be both a file and a directory` +
            (literal ? '' : ' (they do on a case-insensitive or Unicode-normalising filesystem)'),
          where,
        );
      }
      if (isPackageFile(config, rel)) {
        throw new BuildError(`generator ${q(g.name)} returned ${q(rel)}, one of the package's own files (packageDir ${config.packageDir}), which the build never writes`, where);
      }
      try {
        await resolveInside(root, rel);
      } catch (err) {
        if (err instanceof UnsafePathError) throw new BuildError(`generator ${q(g.name)} returned ${q(rel)}: ${err.message}`, { ...where, cause: err });
        throw err;
      }
      owners.set(rel, g.name);
      files.set(key, { generator: g.name, path: rel });
      for (const dir of ancestors(rel).map(fold)) if (!dirs.has(dir)) dirs.set(dir, { generator: g.name, path: rel });
      out.push(f);
    }
  }
  return out;
}

// The one limit and wording of a registry too large to read: the read of the on-disk one, and the build's check of the
// one it would write (PR #47 review W15), so a build never writes a registry the next build refuses.
const REGISTRY_TOO_LARGE = `${REGISTRY_PATH} is larger than ${MAX_HOME_FILE_BYTES / (1024 * 1024)} MiB, past what izzy-ds reads`;

// The on-disk registry under `root`, or null when there is none. One that exists but can't be read, is larger than
// MAX_HOME_FILE_BYTES (read on its descriptor, never in full: issue #25) or isn't a valid registry is a BuildError:
// without it, the build can't tell which files it generated before.
async function onDiskRegistry(root: string): Promise<Registry | null> {
  try {
    const read = await readTextCapped(root, REGISTRY_PATH, MAX_HOME_FILE_BYTES);
    if (read.tooLarge) throw new BuildError(`${REGISTRY_TOO_LARGE}; fix it or delete it`, { path: REGISTRY_PATH });
    return parseRegistry(read.text);
  } catch (err) {
    if (err instanceof BuildError) throw err;
    if (isMissing(err)) return null;
    const message = err instanceof Error ? err.message : String(err);
    const reason = err instanceof RegistryError && message.startsWith(`${REGISTRY_PATH} is `) ? message.slice(`${REGISTRY_PATH} is `.length) : message;
    throw new BuildError(`${REGISTRY_PATH} is invalid: ${reason}; fix it or delete it`, { path: REGISTRY_PATH, cause: err });
  }
}

/** A listed orphan izzy-ds can't tell it wrote: reported, never removed. */
export const unownedOrphan = (rel: string) => `${rel} is listed in ${REGISTRY_PATH} but izzy-ds can't tell it wrote it; delete it if it's stale`;

async function orphansOf(root: string, registry: Registry, produced: readonly GeneratedFile[]): Promise<Orphans> {
  const made = new Set(produced.map((f) => f.path));
  // a listed path that is the same file as one the build writes (a case variant on a case-insensitive filesystem) is no orphan
  const madeFiles = new Set<string>();
  for (const rel of made) {
    const st = await entry(root, rel);
    if (st !== null) madeFiles.add(identity(st));
  }
  const listed = new Set([...registry.generated.web, ...registry.generated.ios, ...registry.generated.android]);
  const kept = new Set(registry.orphans ?? []); // reported before: only ever reported again
  const out: Orphans = { deletable: [], unowned: [] };
  let output: string | null;
  try {
    output = path.join(await realpath(root), OUTPUT_DIR); // the output folder where it is meant to be, never where a link leads
  } catch {
    output = null;
  }
  const recorded = await recordedDigests(root); // read once, so N orphans cost N lookups (T1-11)
  for (const rel of [...new Set([...listed, ...kept])].sort(byCodePoint)) {
    if (made.has(rel)) continue;
    const st = await entry(root, rel);
    if (st === null || madeFiles.has(identity(st))) continue;
    const deletable = listed.has(rel) && !kept.has(rel) && output !== null && rel.startsWith(`${OUTPUT_DIR}/`) && (await ownOutput(root, rel, output, recorded));
    (deletable ? out.deletable : out.unowned).push(rel);
  }
  return out;
}

/**
 * `files` with the registry the build writes listing `unowned` under `orphans` (registry-build.ts renderRegistry), so
 * every later build and freshness run still knows them while their files exist (PR #14 Codex round 3). The same in
 * runBuild and freshness, so a fresh registry compares equal.
 */
export function withRegistryOrphans(files: readonly GeneratedFile[], unowned: readonly string[]): GeneratedFile[] {
  if (unowned.length === 0) return [...files];
  return files.map((f) => {
    if (f.path !== REGISTRY_PATH) return f;
    const registry = JSON.parse(typeof f.contents === 'string' ? f.contents : Buffer.from(f.contents).toString('utf8')) as Registry;
    return { ...f, contents: renderRegistry({ ...registry, orphans: [...unowned].sort(byCodePoint) }) };
  });
}

/**
 * The generated files as `build` writes them: `generated` with the registry listing the orphans the build keeps
 * (`unowned`, see `withRegistryOrphans`), and those orphans. The one step runBuild, checkFreshness and the home artifact
 * share, so the artifact hashes the registry bytes that land on disk. `registry` is the on-disk registry when the caller
 * already loaded it (null: none); left out, it is read here, and one that can't be read lists no orphans (runBuild
 * refuses such a registry itself). A consumer keeps none: its only registry is the synced home's.
 */
export async function registryAsWritten(
  root: string,
  config: Pick<Config, 'role'>,
  generated: readonly GeneratedFile[],
  registry?: Registry | null,
): Promise<{ files: GeneratedFile[]; orphans: Orphans }> {
  const none: Orphans = { deletable: [], unowned: [] };
  let orphans = none;
  if (config.role !== 'consumer') {
    if (registry === undefined) orphans = await findOrphans(root, generated);
    else if (registry !== null) orphans = await orphansOf(root, registry, generated);
  }
  return { files: withRegistryOrphans(generated, orphans.unowned), orphans };
}

// Whether the listed `rel` is an output the build can remove: its real path lies in the output folder, it carries the
// kit's marker, and its bytes show the kit made it (kitMade: where the artifact recorded a digest for it, that digest),
// read without following a link: a link is never one. An output with no marker is never removed, only reported.
async function ownOutput(root: string, rel: string, output: string, recorded: ReadonlyMap<string, string>): Promise<boolean> {
  let real: string;
  try {
    real = await realpath(path.join(root, rel));
  } catch {
    return false;
  }
  const below = path.relative(output, real);
  if (below === '' || below === '..' || below.startsWith(`..${path.sep}`) || path.isAbsolute(below)) return false;
  // read capped on the descriptor, as madeByKit reads (re-check 4 T3-14's sibling): a file over the cap is never removed
  const bytes = await capped(root, rel, MAX_HOME_FILE_BYTES);
  if (bytes === null) return false;
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return hasMarker(buf) && kitMade(rel, buf, recorded);
}

// Codex pass 5 U1-2. Invariant: the bytes of a listed file in tokens-dist/ show izzy-ds made it only by the digest
// tokens-dist/artifact.json recorded for the path, when it recorded one (a hand edit under the kit's header is no evidence); the
// kit's marker (KIT_OUTPUT_MARKER) counts only for a path the artifact has no digest for. The one choke point for both
// questions: replacing (madeByKit) and removing (ownOutput).
function kitMade(rel: string, buf: Buffer, recorded: ReadonlyMap<string, string>): boolean {
  const digest = recorded.get(rel);
  if (digest !== undefined) return sha256(buf) === digest;
  return hasMarker(buf);
}

const hasMarker = (buf: Buffer): boolean => buf.subarray(0, KIT_OUTPUT_MARKER.length).toString('utf8') === KIT_OUTPUT_MARKER;

// The digests the on-disk home artifact recorded for its files, read capped (empty: none, or one that doesn't parse).
async function recordedDigests(root: string): Promise<Map<string, string>> {
  const recorded = new Map<string, string>();
  const art = await capped(root, ARTIFACT_PATH, MAX_HOME_FILE_BYTES);
  if (art !== null) {
    try {
      for (const [rel, digest] of Object.entries(parseArtifact(Buffer.from(art).toString('utf8')).files)) recorded.set(rel, digest);
    } catch {
      // an artifact that doesn't parse records nothing
    }
  }
  return recorded;
}

/** The orphans of a build: the ones it removes, and the listed ones it can't tell it wrote (reported, never removed). */
export interface Orphans {
  deletable: string[];
  unowned: string[];
}

/**
 * The paths the on-disk registry (`tokens-dist/registry.json` under `root`) lists as generated, or as orphans it kept before,
 * that still exist and that `produced` no longer contains, sorted, split by what the build may do with them. The registry is committed, so a
 * pull request can list any path in it: a path is `deletable` only when its real path lies in the output folder
 * (`tokens-dist/` under the root's real path), it carries the kit's marker (`KIT_OUTPUT_MARKER`) and, where the on-disk
 * artifact recorded a digest for it, its bytes still hash to that digest (kitMade, pass 5 U1-2); any other is `unowned`,
 * reported and never removed, and so is every path the registry lists under `orphans` (a forged entry can only cause a
 * report). Only the tokens generator's `tokens-dist/css/aliases.css` carries the marker; the web adapter's
 * token outputs (`tokens-dist/css/tokens.css`, `tailwind.css`, `themes.json`) carry none, so their orphans are report-only.
 * A missing or unreadable registry has none (runBuild refuses an unreadable one itself).
 */
export async function findOrphans(root: string, produced: readonly GeneratedFile[]): Promise<Orphans> {
  let registry: Registry | null;
  try {
    registry = await onDiskRegistry(root);
  } catch {
    return { deletable: [], unowned: [] };
  }
  return registry === null ? { deletable: [], unowned: [] } : orphansOf(root, registry, produced);
}

// Refuses a path writeFileSafe or removeFileSafe would act on through a symlink or fail on midway: an existing
// directory above it that is a symlink (even one that stays in the repo) or not a directory, and an existing entry at
// the path that is a symlink or not a regular file. runBuild runs it on every path before the first write, and again
// right before each write and each removal, so a symlink swapped in meanwhile is refused too. That leaves only the
// window between this check and the safe-fs call, the same race safe-fs's own threat model already accepts.
export async function assertPlainPath(root: string, rel: string, action: 'write' | 'remove'): Promise<void> {
  const fail = (why: string, fix?: string) =>
    new BuildError(
      `${action === 'write' ? `${q(rel)} can't be written` : `${q(rel)} is no longer generated, but can't be removed`}: ${why}` +
        (fix === undefined ? '' : `; ${fix}`),
      { path: rel },
    );
  for (const dir of ancestors(rel)) {
    const st = await entry(root, dir);
    if (st === null) return; // nothing below it exists either
    // The file below is the project's, or the build's own output: the symlink is what needs fixing, never the file.
    if (st.isSymbolicLink())
      throw fail(`${q(dir)} is a symlink, and izzy-ds build never goes through one`, `replace the symlink ${q(dir)} with a real directory`);
    if (!st.isDirectory()) throw fail(`${q(dir)} is not a directory`);
  }
  const byHand = action === 'remove' ? 'remove it by hand' : undefined;
  const leaf = await entry(root, rel);
  if (leaf?.isSymbolicLink()) throw fail('it is a symlink, and izzy-ds build never goes through one', byHand);
  if (leaf !== null && !leaf.isFile()) throw fail('it is not a regular file', byHand);
}

/**
 * What izzy-ds can tell it made in the output folder, gathered once per build or plan (Codex re-check 4 T1-11, T3-13,
 * T4-8: one set, so asking about N files costs N lookups, never N copies of the registry's lists): the on-disk registry
 * (null: none), the paths it lists as generated, and the digests the on-disk home artifact recorded for its files (empty:
 * none, or one that doesn't parse). `madeByKit` requires one, so no caller can ask without it.
 */
export interface KitEvidence {
  registry: Registry | null;
  generated: ReadonlySet<string>;
  recorded: ReadonlyMap<string, string>;
}

/** The KitEvidence for `root`, given its on-disk registry (loadOnDiskRegistry). Reads the artifact capped. */
export async function kitEvidence(root: string, registry: Registry | null): Promise<KitEvidence> {
  const generated = new Set<string>();
  if (registry !== null) for (const list of [registry.generated.web, registry.generated.ios, registry.generated.android]) for (const rel of list) generated.add(rel);
  return { registry, generated, recorded: await recordedDigests(root) };
}

// `rel`'s bytes read on its descriptor, at most `cap` of them (Codex re-check 4 T3-14: a file grown after its lstat costs
// at most cap + 1 bytes), or null when it is larger, missing or can't be read
async function capped(root: string, rel: string, cap: number): Promise<Uint8Array | null> {
  try {
    const read = await readBytesCapped(root, rel, cap);
    return read.tooLarge ? null : read.bytes;
  } catch {
    return null;
  }
}

/**
 * Codex re-check 3 S3-4/S4-2 and re-check 4 T1-3, T3-14. Invariant: the build an approved setup plan runs (the
 * `--only-delete=` form) replaces a file in the output folder only when that file's own bytes show izzy-ds made it,
 * since the plan holds no copy of it: they are what the build writes now; or the file is the registry (one that loads)
 * or a home artifact that parses; or the registry lists it as generated and its bytes carry the kit's marker or hash to
 * the digest the on-disk artifact recorded for it (pass 5 U1-2: where it recorded one, only that digest; kitMade). Registry membership alone is never proof: a handwritten file at a
 * listed path is refused. A missing path, or anything outside `tokens-dist/`, is not asked (outside it every destination is
 * named in the plan's diff). Planning asks the same question (setup.ts), over every file in `tokens-dist/` when the token
 * source is only planned. Every read is capped on the descriptor (the larger of MAX_HOME_FILE_BYTES and the expected
 * output); a file over the cap is no evidence.
 */
export async function madeByKit(root: string, rel: string, evidence: KitEvidence, contents?: string | Uint8Array): Promise<boolean> {
  if (!rel.startsWith(`${OUTPUT_DIR}/`)) return true;
  const st = await entry(root, rel);
  if (st === null || !st.isFile()) return true; // nothing to replace; a link or a folder is assertPlainPath's to refuse
  if (rel === REGISTRY_PATH) return evidence.registry !== null;
  const want = contents === undefined ? null : typeof contents === 'string' ? Buffer.from(contents, 'utf8') : Buffer.from(contents);
  const isArtifact = rel === ARTIFACT_PATH;
  const listed = evidence.generated.has(rel);
  if (!isArtifact && !listed && (want === null || st.size !== BigInt(want.byteLength))) return false; // nothing else could show it
  const bytes = await capped(root, rel, Math.max(MAX_HOME_FILE_BYTES, want?.byteLength ?? 0));
  if (bytes === null) return false;
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (want !== null && buf.equals(want)) return true;
  if (isArtifact) {
    try {
      parseArtifact(buf.toString('utf8'));
      return true;
    } catch {
      return false;
    }
  }
  if (!listed) return false;
  return kitMade(rel, buf, evidence.recorded);
}

/** The refusal of a file in `tokens-dist/` an approved plan's build would replace but can't tell it made (madeByKit). */
export const notMadeByKit = (rel: string) =>
  new BuildError(
    `${q(rel)} is already there, and izzy-ds can't tell it made it (its bytes aren't what the build writes, and it isn't a file ${REGISTRY_PATH} lists whose bytes hash to the digest ${ARTIFACT_PATH} recorded for it or, where that records none, carry the kit's marker), so the setup plan's build won't replace it: the plan holds no copy of it; move it out of ${OUTPUT_DIR}/ (or delete it), then plan the setup again`,
    { path: rel },
  );

/** The on-disk registry, or null when there is none; BuildError when one is there but invalid (runBuild's own read). */
export const loadOnDiskRegistry = (root: string): Promise<Registry | null> => onDiskRegistry(root);

/**
 * Generates everything (generateAll), checks every destination and orphan, then writes each file in order and removes
 * each deletable orphan (findOrphans: in `tokens-dist/` by real path, with the kit's marker). An orphan that is the same file
 * as one just written (a case variant on a case-insensitive filesystem) is kept. Returns the listed orphans it can't
 * tell it wrote, `unowned`, for the caller to report. A consumer removes none: its only registry is the synced home's,
 * under homeLayout(config).registryRoot, which lists the home's files, and `izzy-ds sync` owns those.
 */
export async function runBuild(
  root: string,
  config: Config,
  gens: readonly Generator[] = generators,
  // Codex re-check R4-5: the deletions the approved plan named (`izzy-ds build --only-delete=`); absent: no limit.
  // Codex re-check 4 T3-6, T4-2: the destinations outside tokens-dist/ the approved plan named (`--only-write=`); absent: no limit
  opts: { allowDeletes?: readonly string[]; allowWrites?: readonly string[] } = {},
): Promise<{ written: string[]; removed: string[]; unowned: string[] }> {
  const generatedFiles = await generateAll(root, config, gens);
  const registry = config.role === 'consumer' ? null : await onDiskRegistry(root);
  // the DESIGN.md mirrors' ownership, decided before the first write (design-md/mirror.ts); a mirror is never removed
  if (config.role !== 'consumer') await assertMirrorsWritable(root, config, generatedFiles);
  const { files, orphans: found } = await registryAsWritten(root, config, generatedFiles, registry); // kept orphans stay listed, so later runs report them
  const orphans = found.deletable;
  // the registry as written, its orphans listed, against the cap the next build reads it with: before the first write
  const registryOut = files.find((f) => f.path === REGISTRY_PATH);
  if (registryOut !== undefined && (typeof registryOut.contents === 'string' ? Buffer.byteLength(registryOut.contents) : registryOut.contents.byteLength) > MAX_HOME_FILE_BYTES) {
    throw new BuildError(`${REGISTRY_TOO_LARGE}; the build wrote nothing (it would list fewer tokens, or fewer orphans, to fit)`, { path: REGISTRY_PATH });
  }
  for (const f of files) await assertPlainPath(root, f.path, 'write');
  for (const rel of orphans) await assertPlainPath(root, rel, 'remove');
  // before the first write: a source edit between planning and the apply can't make the build delete what the plan
  // didn't name (the setup plan's build step names every file it may delete)
  // S1-10: through a set, so the check is orphans + approved, never orphans x approved
  const allowed = opts.allowDeletes === undefined ? undefined : new Set(opts.allowDeletes);
  const unnamed = allowed === undefined ? undefined : orphans.find((rel) => !allowed.has(rel));
  if (unnamed !== undefined) {
    // S4-12: no partial command (init --scaffold needs the options it was planned with): the reader repeats their own
    throw new BuildError(`${JSON.stringify(unnamed)} would be deleted by this build, but the approved plan didn't name it; plan the setup again (the same command, with the same options), then apply`);
  }
  // T3-6, T4-2. Invariant: the plan's build writes outside tokens-dist/ only a destination the approved plan named, so a
  // destination the build picks now and the plan didn't (a higher-priority CODEOWNERS added since) is refused before the
  // first write, never written
  if (opts.allowWrites !== undefined) {
    // Codex pass 5 U4-2, review 1 H01: `Tokens-Dist/…`, `tokenſ-dist/…`, `tokens-dist./…` are tokens-dist/ on some checkout, never outside it
    const alias = files.find((f) => isDistCaseAlias(f.path));
    if (alias !== undefined) {
      throw new BuildError(
        `${q(alias.path)} would be written by this build, but its first folder is ${DIST_ALIAS_WHY}, which a case-insensitive or Windows checkout takes for ${OUTPUT_DIR}/; spell that folder ${OUTPUT_DIR} in the configuration that names it, then plan the setup again`,
        { path: alias.path },
      );
    }
    const named = new Set(opts.allowWrites);
    const unnamedWrite = files.find((f) => !f.path.startsWith(`${OUTPUT_DIR}/`) && !named.has(f.path));
    if (unnamedWrite !== undefined) {
      throw new BuildError(
        `${q(unnamedWrite.path)} would be written by this build, but the approved plan didn't name it (the build picks its destinations from the checkout as it is now); plan the setup again (the same command, with the same options), then apply`,
        { path: unnamedWrite.path },
      );
    }
  }
  // S3-4/S4-2: and replaces no file in tokens-dist/ it can't tell it made, the plan holding no copy of it
  if (opts.allowDeletes !== undefined) {
    const evidence = await kitEvidence(root, registry);
    for (const f of files) if (!(await madeByKit(root, f.path, evidence, f.contents))) throw notMadeByKit(f.path);
  }

  for (const f of files) {
    await assertPlainPath(root, f.path, 'write'); // again, right before it is written
    await writeFileSafe(root, f.path, f.contents);
  }

  const written = new Set<string>();
  for (const f of files) {
    const st = await entry(root, f.path);
    if (st !== null) written.add(identity(st));
  }
  const removed: string[] = [];
  for (const rel of orphans) {
    const st = await entry(root, rel); // compared right before its removal
    if (st === null || written.has(identity(st))) continue;
    await assertPlainPath(root, rel, 'remove'); // again, right before it is removed
    await removeFileSafe(root, rel);
    removed.push(rel);
  }
  return { written: files.map((f) => f.path), removed, unowned: found.unowned };
}
