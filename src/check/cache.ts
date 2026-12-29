// The rendered-result cache. A hit is a promise that nothing the result depends on has changed, so the entry holds
// the full key and the input digest and both must match exactly. Anything unreadable, malformed or unexpected is a
// miss: the cache can make a run faster, never wrong and never blocked. Only `pass` and `fail` results are stored
// (v1 caches the rendered stage only; source rules always run). The caller never reads it for the nightly tier.
// A cache the repository controls could forge passes, so `cacheUse` decides first whether a run may read or write it.
import type { Dirent } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { isCI } from '../core/env.js';
import { readTextSafe, removeFileSafe, sha256, writeFileSafe } from '../core/safe-fs.js';
import type { CheckUnitResult, Platform, Tier } from '../core/types.js';
import { UNJUDGED_MOST, unjudgedSize } from '../core/unjudged.js';
import { GitError, trackedCacheFiles } from './git.js';

export const CACHE_DIR = '.izzy-ds/cache';

/** In CI, the rendered cache is read only when this is exactly '1' (spec §7.1). */
export const TRUST_CACHE_ENV = 'IZZY_DS_TRUST_CACHE';

/** Whether a run reads and writes the rendered cache. */
export interface CacheUse {
  read: boolean;
  write: boolean;
}

const OFF: CacheUse = { read: false, write: false };

/**
 * How a run may use the rendered cache, given what it would do otherwise (`wanted`), and the unit explaining a cache
 * it ignores. An entry is plain JSON whose key and digest anyone can compute, so:
 * - when any segment of its path (`.izzy-ds`, `.izzy-ds/cache`, `.izzy-ds/cache/rendered`) or any entry in it is a
 *   symlink, or a segment isn't a directory or an entry isn't a regular file, the cache is off for the run, reads and
 *   writes, with not-run unit `core:cache` naming it. A committed symlink (`.izzy-ds/cache -> ../seed`) would lead
 *   the cache to entries the git test below never sees, since its pathspec matches neither the link nor its target;
 * - when git tracks (commits or stages) any file under a `.izzy-ds/cache/`, the cache is off for the run, reads and
 *   writes, with not-run unit `core:cache` naming the first such file. A root outside a git work tree skips the test;
 *   git failing inside one turns the cache off too, with error unit `core:cache`;
 * - in CI (`isCI(env)`), it's read only when IZZY_DS_TRUST_CACHE is '1': a restored cache is only as trustworthy as
 *   whoever could write it. It's still written, so a job that restores it from storage untrusted PRs can't write can
 *   opt in.
 * git isn't asked when the run would neither read nor write.
 */
/** Whether this environment reads the cache at all: a CI job only when told to trust what was restored (spec §7.1). */
export const mayReadCache = (env: NodeJS.ProcessEnv): boolean => !isCI(env) || env[TRUST_CACHE_ENV] === '1';

export async function cacheUse(root: string, env: NodeJS.ProcessEnv, wanted: CacheUse): Promise<{ use: CacheUse; unit?: CheckUnitResult }> {
  const use: CacheUse = { read: wanted.read && mayReadCache(env), write: wanted.write };
  if (!use.read && !use.write) return { use: OFF };
  const ignored = (outcome: 'not-run' | 'error', detail: string) => ({
    use: OFF, unit: { unit: 'core:cache', scope: 'core', stage: 'rendered', outcome, findings: [], detail } satisfies CheckUnitResult,
  });
  let odd: OddPath | null;
  try {
    odd = await oddCachePath(root);
  } catch (err) {
    return ignored('error', `can't check the rendered cache path (${err instanceof Error ? err.message : String(err)}); the rendered cache is ignored`);
  }
  if (odd !== null) {
    const what = { symlink: 'is a symlink', 'not-dir': 'is not a directory', 'not-file': 'is not a regular file' }[odd.kind];
    const fix = odd.entry ? 'delete it' : 'replace it with a real directory';
    return ignored('not-run', `the rendered cache path ${odd.path} ${what}; the cache is ignored — ${fix}`);
  }
  let tracked: string[] | null;
  try {
    tracked = await trackedCacheFiles(root);
  } catch (err) {
    if (!(err instanceof GitError)) throw err;
    return ignored('error', `can't list the cache files git tracks (${err.message}); the rendered cache is ignored`);
  }
  if (tracked !== null && tracked.length > 0) {
    return ignored('not-run', `cache files are committed to git (${tracked[0]}); the rendered cache is ignored — remove them from the index`);
  }
  return { use };
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const renderConfig = z
  .object({
    brand: z.string(),
    appearance: z.string(),
    direction: z.enum(['ltr', 'rtl']),
    textSize: z.enum(['default', 'largest']),
    locale: z.string(),
  })
  .strict();

const finding = z
  .object({
    rule: z.string(),
    scope: z.enum(['core', 'web', 'ios', 'android']),
    stage: z.enum(['freshness', 'spec', 'source', 'rendered']),
    message: z.string(),
    file: z.string().optional(),
    line: z.number().optional(),
    symbol: z.string().optional(),
    snippet: z.string().optional(),
    render: z
      .object({
        component: z.string(),
        state: z.string(),
        config: renderConfig,
        element: z.string().optional(),
        check: z.string().optional(),
        exceptable: z.union([z.strictObject({ name: z.string() }), z.strictObject({ refused: z.string() })]).optional(),
        numbered: z.string().optional(),
        unplaced: z.string().optional(),
      })
      .strict()
      .optional(),
    suppression: z.object({ marker: z.string(), reason: z.string().optional() }).strict().optional(),
  })
  .strict();

// within the bounds a check keeps (core/unjudged.ts), so an entry can't bring back more than a run would give
const unjudgedItems = z
  .object({
    rule: z.string(),
    why: z.string().max(UNJUDGED_MOST.why),
    elements: z.array(z.string().max(UNJUDGED_MOST.name)),
    inside: z.literal(true).optional(),
    unnamed: z.literal(true).optional(),
    more: z.literal(true).optional(),
  })
  .strict();

const unjudgedField = z.array(unjudgedItems).refine((field) => {
  const listed = new Map<string, number>();
  for (const g of field) listed.set(g.rule, (listed.get(g.rule) ?? 0) + 1 + g.elements.length);
  return unjudgedSize(field) <= UNJUDGED_MOST.size && [...listed.values()].every((n) => n <= UNJUDGED_MOST.items);
});

// Only pass and fail are ever cached, so only they are ever accepted back. `partial` is not a key here, so a result that left a
// step out is neither written nor read (issue #318).
const unitResult = z
  .object({
    unit: z.string(),
    scope: z.enum(['core', 'web', 'ios', 'android']),
    stage: z.enum(['freshness', 'spec', 'source', 'rendered']),
    outcome: z.enum(['pass', 'fail']),
    findings: z.array(finding),
    detail: z.string().optional(),
    advice: z.string().optional(),
    unjudged: unjudgedField.optional(),
    requires: z.literal('ci-environment').optional(),
  })
  .strict();

// Format 2 (PR #37 review G01): entries hold the stored screenshot repair command (cliCommand's form, no --root). A
// format 1 entry may name the checkout it was written in, so it is never read.
// Format 3 (PR #47 review W06): a format 2 '@platform' entry may hold a files call's unanswered [], which reads as a
// completed platform-wide answer, so no format 2 entry is read either.
// Format 4 (PR #60 review 2, F5): a format 3 entry may hold a Storybook story's findings from before they named their axe
// rule and element; the digest holds the kit's version, which builds of one release share, so no format 3 entry is read.
// Format 5 (#160 review 2, finding 2): a format 4 entry may hold a fail unit that also stands for a check that didn't run,
// which now is a not-run outcome of its own and never cached; a reasoned exception would pass that unit.
// Format 6 (#125): a format 5 entry holds a state's results from before its reflow was judged; reused, the state would have
// no `#reflow` unit and nothing would say so.
// Format 7 (#126): the same of a format 6 entry and the `#text-spacing` unit.
// Format 8 (#270): the same of a format 7 entry and the `#axe-320` unit.
// Format 9 (#306): an older entry may hold a reflow or text spacing finding that was an artefact of the measurement, or
// lack the note on what couldn't be judged; the digest's kit version doesn't tell the two apart, so none is read.
// Format 10 (#321): the same of a format 9 entry, for ten older faults of that measurement and one of tables.
// Format 11 (#324): a format 10 entry says nothing of what its unit left unjudged, which would read as a unit that judged
// everything, and an accepted exception for such an item as one that matches nothing.
// Format 12 (#338): a format 11 entry may hold a fail for a text of a font under 2 px that loses half a px ("cut by 1"), which
// now is counted as not judged.
// Format 13 (#339): a format 12 entry may hold a pass of the check for hard-coded strings that didn't read a form's text, or a
// finding of it at a wrong place; as with format 9, the kit's version doesn't tell the two apart.
// Format 14 (#318): a format 13 entry may hold a pass whose hover step stopped half way, which reads as one that judged
// everything; such a result is now `partial`, and never stored.
// Format 15 (#340): a format 14 entry may hold a fail for content that shows, in a scrolling region that something around it cuts.
const CACHE_FORMAT = 15;
const entry = z.object({ version: z.literal(CACHE_FORMAT), key: z.string(), digest: z.string().min(1), results: z.array(unitResult) }).strict();

interface OddPath {
  path: string;
  kind: 'symlink' | 'not-dir' | 'not-file';
  entry: boolean; // an entry file, not a directory on the way
}

/**
 * The first path on the way to the rendered entries, then the first entry in code-unit order, that isn't what the
 * cache expects: each of `.izzy-ds`, `.izzy-ds/cache` and `.izzy-ds/cache/rendered` a real directory (an lstat, so a
 * symlink is seen, not followed), and every entry a regular file. A directory that doesn't exist yet is fine: there
 * is nothing to read, and the writes create real directories. The root itself may sit below symlinks (macOS tmpdir):
 * only the cache's own path, which the repository could plant, is checked.
 */
async function oddCachePath(root: string): Promise<OddPath | null> {
  const missing = (err: unknown) => ['ENOENT', 'ENOTDIR'].includes(String((err as NodeJS.ErrnoException | null)?.code));
  const dirs = ['.izzy-ds', CACHE_DIR, `${CACHE_DIR}/rendered`];
  for (const rel of dirs) {
    let isLink: boolean;
    let isDir: boolean;
    try {
      const st = await lstat(path.join(root, ...rel.split('/')));
      isLink = st.isSymbolicLink();
      isDir = st.isDirectory();
    } catch (err) {
      if (missing(err)) return null;
      throw err;
    }
    if (isLink) return { path: rel, kind: 'symlink', entry: false };
    if (!isDir) return { path: rel, kind: 'not-dir', entry: false };
  }
  let entries: Dirent[];
  try {
    entries = await readdir(path.join(root, ...CACHE_DIR.split('/'), 'rendered'), { withFileTypes: true });
  } catch (err) {
    if (missing(err)) return null;
    throw err;
  }
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const at = `${CACHE_DIR}/rendered/${e.name}`;
    if (e.isSymbolicLink()) return { path: at, kind: 'symlink', entry: true };
    if (!e.isFile()) return { path: at, kind: 'not-file', entry: true };
  }
  return null;
}

/** A deep copy of JSON-shaped data into null-prototype objects, or null when any object has a forbidden key. */
const REFUSED = Symbol('refused');
function plain(value: unknown): unknown {
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      const copy = plain(item);
      if (copy === REFUSED) return REFUSED;
      out.push(copy);
    }
    return out;
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const k of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(k)) return REFUSED;
      const copy = plain((value as Record<string, unknown>)[k]);
      if (copy === REFUSED) return REFUSED;
      out[k] = copy;
    }
    return out;
  }
  return value;
}

/** `subject` is a component name, or '@platform' for the platform-wide rendered work. */
export function cacheKey(platform: Platform, subject: string, tier: Tier): string {
  return JSON.stringify(['rendered', platform, subject, tier]); // unambiguous whatever the subject contains
}

function entryPath(key: string): string {
  const hex = sha256(key).slice('sha256:'.length, 'sha256:'.length + 32);
  return `${CACHE_DIR}/rendered/${hex}.json`;
}

/** The cached results, or null on any miss: absent, unreadable, malformed, a different key or a different digest. */
export async function readCache(root: string, key: string, digest: string): Promise<CheckUnitResult[] | null> {
  if (digest === '') return null;
  try {
    const parsed = plain(JSON.parse(await readTextSafe(root, entryPath(key))));
    if (parsed === REFUSED) return null;
    const checked = entry.safeParse(parsed);
    if (!checked.success) return null;
    if (checked.data.key !== key || checked.data.digest !== digest) return null;
    return checked.data.results as CheckUnitResult[];
  } catch {
    return null; // a read, path or parse failure is a miss, never an error
  }
}

/** True when the entry was written. False (and nothing written) for an error or not-run result, a forbidden key, an empty digest, or any write failure. */
export async function writeCache(root: string, key: string, digest: string, results: CheckUnitResult[]): Promise<boolean> {
  if (digest === '') return false;
  try {
    const copy = plain(JSON.parse(JSON.stringify({ version: CACHE_FORMAT, key, digest, results })));
    if (copy === REFUSED) return false;
    const checked = entry.safeParse(copy); // rejects error and not-run outcomes
    if (!checked.success) return false;
    await writeFileSafe(root, entryPath(key), JSON.stringify(checked.data));
    return true;
  } catch {
    return false;
  }
}

/** Removes the entry for `key`, so no later run reads it. Absent, or not removable: nothing to do (a miss is not an error). */
export async function dropCache(root: string, key: string): Promise<void> {
  await removeFileSafe(root, entryPath(key)).catch(() => undefined);
}
