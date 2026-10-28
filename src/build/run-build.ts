// `izzy-ds build` (spec §9.3: build writes generated files, and nothing else). Every registered generator for the
// repo's role runs first, against the disk as it is, and every refusal happens then: a path outside the repo or not
// repo-relative POSIX, two generators claiming one path, an output that can't be written (a symlink, a directory, a
// file where a directory must go) or an orphan that can't be removed. Only then is anything written, each file
// atomically through writeFileSafe, and the orphans removed through removeFileSafe.
import { lstat, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Config } from '../core/config.js';
import { loadRegistry, type Registry } from '../core/registry.js';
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

async function orNull<T>(read: Promise<T>): Promise<T | null> {
  try {
    return await read;
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

// Role `both` runs every generator; `home` and `consumer` those whose roles (default ['home']) include the role.
const runsFor = (g: Generator, role: Config['role']) => role === 'both' || (g.roles ?? ['home']).includes(role);

/**
 * Every file the generators for `config.role` produce, in generator order. Throws BuildError, naming the generator,
 * for a path that isn't repo-relative POSIX or resolves outside `root`, and for a path two generators (or one, twice)
 * return. Writes nothing.
 */
export async function generateAll(root: string, config: Config, gens: readonly Generator[] = generators): Promise<GeneratedFile[]> {
  const out: GeneratedFile[] = [];
  const owners = new Map<string, string>();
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
      try {
        await resolveInside(root, rel);
      } catch (err) {
        if (err instanceof UnsafePathError) throw new BuildError(`generator ${q(g.name)} returned ${q(rel)}: ${err.message}`, { ...where, cause: err });
        throw err;
      }
      owners.set(rel, g.name);
      out.push(f);
    }
  }
  return out;
}

/**
 * The paths the on-disk registry (`dist/registry.json` under `root`) lists as generated that still exist and that
 * `produced` no longer contains, sorted. Only paths under `dist/` count: platform token outputs live there (Global
 * Constraints), so an entry elsewhere was never generated and is never removed. An unreadable registry has none.
 */
export async function findOrphans(root: string, produced: readonly GeneratedFile[]): Promise<string[]> {
  let registry: Registry;
  try {
    registry = await loadRegistry(root);
  } catch {
    return [];
  }
  const made = new Set(produced.map((f) => f.path));
  const listed = new Set([...registry.generated.web, ...registry.generated.ios, ...registry.generated.android]);
  const orphans: string[] = [];
  for (const rel of [...listed].sort(byCodePoint)) {
    if (made.has(rel) || !rel.startsWith('dist/')) continue;
    if ((await orNull(lstat(path.join(root, rel)))) !== null) orphans.push(rel);
  }
  return orphans;
}

// Refuses, before any write, what writeFileSafe would refuse or fail on midway: an existing ancestor that isn't a
// directory, and an existing entry at the path that is a symlink or not a regular file. (generateAll has already
// checked that the path resolves inside the root.)
async function assertWritable(root: string, rel: string): Promise<void> {
  const segments = rel.split('/');
  for (let i = 1; i < segments.length; i++) {
    const dir = segments.slice(0, i).join('/');
    const st = await orNull(stat(path.join(root, dir)));
    if (st === null) break;
    if (!st.isDirectory()) throw new BuildError(`${q(rel)} can't be written: ${q(dir)} is not a directory`, { path: rel });
  }
  const leaf = await orNull(lstat(path.join(root, rel)));
  if (leaf?.isSymbolicLink()) throw new BuildError(`${q(rel)} is a symlink; izzy-ds build never writes through one`, { path: rel });
  if (leaf !== null && !leaf.isFile()) throw new BuildError(`${q(rel)} exists and is not a regular file`, { path: rel });
}

// Refuses, before any write, an orphan removeFileSafe would refuse: one that resolves outside the root, a symlink, or
// anything but a regular file.
async function assertRemovable(root: string, rel: string): Promise<void> {
  const fail = (why: string, cause?: unknown) =>
    new BuildError(`${q(rel)} is no longer generated, but ${why}; remove it by hand`, { path: rel, cause });
  try {
    await resolveInside(root, rel);
  } catch (err) {
    if (err instanceof UnsafePathError) throw fail(`can't be removed safely: ${err.message}`, err);
    throw err;
  }
  const leaf = await orNull(lstat(path.join(root, rel)));
  if (leaf?.isSymbolicLink()) throw fail('it is a symlink and izzy-ds build never removes one');
  if (leaf !== null && !leaf.isFile()) throw fail('it is not a regular file');
}

/**
 * Generates everything (generateAll), checks every destination and orphan, then writes each file in order and removes
 * each orphan. A consumer removes none: its only registry is the synced home's, under homeLayout(config).registryRoot,
 * which lists the home's files, and `izzy-ds sync` owns those.
 */
export async function runBuild(
  root: string,
  config: Config,
  gens: readonly Generator[] = generators,
): Promise<{ written: string[]; removed: string[] }> {
  const files = await generateAll(root, config, gens);
  const orphans = config.role === 'consumer' ? [] : await findOrphans(root, files);
  for (const f of files) await assertWritable(root, f.path);
  for (const rel of orphans) await assertRemovable(root, rel);
  for (const f of files) await writeFileSafe(root, f.path, f.contents);
  for (const rel of orphans) await removeFileSafe(root, rel);
  return { written: files.map((f) => f.path), removed: orphans };
}
