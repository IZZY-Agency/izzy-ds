// `izzy-ds build` (spec §9.3: build writes generated files, and nothing else). Every registered generator for the
// repo's role runs first, against the disk as it is, and every refusal happens then:
// - a path outside the repo or not repo-relative POSIX;
// - two generators claiming one path, or one path a directory of another;
// - an invalid on-disk registry;
// - an output that can't be written, or an orphan that can't be removed (a symlink anywhere between the root and the
//   file, the file a directory, a file where a directory must go).
// Only then is anything written, each file atomically through writeFileSafe, and the orphans removed through
// removeFileSafe. The build never writes or removes through a symlink, not even one that stays inside the repo.
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '../core/config.js';
import { loadRegistry, REGISTRY_PATH, RegistryError, type Registry } from '../core/registry.js';
import { isRepoPath, removeFileSafe, resolveInside, UnsafePathError, writeFileSafe } from '../core/safe-fs.js';
import type { GeneratedFile, Generator } from '../core/seams.js';
import { BuildError } from './build-error.js';
import { generators } from './generators.js';

export { BuildError } from './build-error.js';

const q = (s: string) => JSON.stringify(s);
const codeOf = (err: unknown): unknown => (err as NodeJS.ErrnoException | null)?.code;
const isMissing = (err: unknown) => codeOf(err) === 'ENOENT' || codeOf(err) === 'ENOTDIR';
// UTF-8 byte order is code-point order (never localeCompare).
const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));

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

// Role `both` runs every generator; `home` and `consumer` those whose roles (default ['home']) include the role.
export const runsFor = (g: Generator, role: Config['role']) => role === 'both' || (g.roles ?? ['home']).includes(role);

/**
 * Every file the generators for `config.role` produce, in generator order. Throws BuildError, naming the generators,
 * for a path that isn't repo-relative POSIX or resolves outside `root`, for a path two generators (or one, twice)
 * return, and for a path that another returned path needs as a directory (`dist/x` and `dist/x/y`). Writes nothing.
 */
export async function generateAll(root: string, config: Config, gens: readonly Generator[] = generators): Promise<GeneratedFile[]> {
  const out: GeneratedFile[] = [];
  const owners = new Map<string, string>(); // path → the generator that returned it
  const dirs = new Map<string, { generator: string; path: string }>(); // directory above a returned path → its first path
  for (const g of gens) {
    if (!runsFor(g, config.role)) continue;
    for (const f of await g.generate(root, config)) {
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
      const below = dirs.get(rel);
      const above = ancestors(rel).find((dir) => owners.has(dir));
      const clash = below ?? (above === undefined ? undefined : { generator: owners.get(above)!, path: above });
      if (clash !== undefined)
        throw new BuildError(
          `${clash.generator === g.name ? `generator ${q(g.name)} returns` : `generators ${q(clash.generator)} and ${q(g.name)} return`} ` +
            `${q(clash.path)} and ${q(rel)}; one path can't be both a file and a directory`,
          where,
        );
      try {
        await resolveInside(root, rel);
      } catch (err) {
        if (err instanceof UnsafePathError) throw new BuildError(`generator ${q(g.name)} returned ${q(rel)}: ${err.message}`, { ...where, cause: err });
        throw err;
      }
      owners.set(rel, g.name);
      for (const dir of ancestors(rel)) if (!dirs.has(dir)) dirs.set(dir, { generator: g.name, path: rel });
      out.push(f);
    }
  }
  return out;
}

// The on-disk registry under `root`, or null when there is none. One that exists but can't be read or isn't a valid
// registry is a BuildError: without it, the build can't tell which files it generated before.
async function onDiskRegistry(root: string): Promise<Registry | null> {
  try {
    return await loadRegistry(root);
  } catch (err) {
    if (isMissing(err)) return null;
    const message = err instanceof Error ? err.message : String(err);
    const reason = err instanceof RegistryError && message.startsWith(`${REGISTRY_PATH} is `) ? message.slice(`${REGISTRY_PATH} is `.length) : message;
    throw new BuildError(`${REGISTRY_PATH} is invalid: ${reason}; fix it or delete it`, { path: REGISTRY_PATH, cause: err });
  }
}

async function orphansOf(root: string, registry: Registry, produced: readonly GeneratedFile[]): Promise<string[]> {
  const made = new Set(produced.map((f) => f.path));
  const listed = new Set([...registry.generated.web, ...registry.generated.ios, ...registry.generated.android]);
  const orphans: string[] = [];
  for (const rel of [...listed].sort(byCodePoint)) {
    if (made.has(rel) || !rel.startsWith('dist/')) continue;
    if ((await entry(root, rel)) !== null) orphans.push(rel);
  }
  return orphans;
}

/**
 * The paths the on-disk registry (`dist/registry.json` under `root`) lists as generated that still exist and that
 * `produced` no longer contains, sorted. Only paths under `dist/` count: platform token outputs live there (Global
 * Constraints), so an entry elsewhere was never generated and is never removed. A missing or unreadable registry has
 * none (runBuild refuses an unreadable one itself).
 */
export async function findOrphans(root: string, produced: readonly GeneratedFile[]): Promise<string[]> {
  let registry: Registry | null;
  try {
    registry = await onDiskRegistry(root);
  } catch {
    return [];
  }
  return registry === null ? [] : orphansOf(root, registry, produced);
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
 * Generates everything (generateAll), checks every destination and orphan, then writes each file in order and removes
 * each orphan. An orphan that is the same file as one just written (a case variant on a case-insensitive filesystem)
 * is kept. A consumer removes none: its only registry is the synced home's, under homeLayout(config).registryRoot,
 * which lists the home's files, and `izzy-ds sync` owns those.
 */
export async function runBuild(
  root: string,
  config: Config,
  gens: readonly Generator[] = generators,
): Promise<{ written: string[]; removed: string[] }> {
  const files = await generateAll(root, config, gens);
  const registry = config.role === 'consumer' ? null : await onDiskRegistry(root);
  const orphans = registry === null ? [] : await orphansOf(root, registry, files);
  for (const f of files) await assertPlainPath(root, f.path, 'write');
  for (const rel of orphans) await assertPlainPath(root, rel, 'remove');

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
  return { written: files.map((f) => f.path), removed };
}
