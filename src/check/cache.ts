// The rendered-result cache. A hit is a promise that nothing the result depends on has changed, so the entry holds
// the full key and the input digest and both must match exactly. Anything unreadable, malformed or unexpected is a
// miss: the cache can make a run faster, never wrong and never blocked. Only `pass` and `fail` results are stored
// (v1 caches the rendered stage only; source rules always run). The caller never reads it for the nightly tier.
// A cache the repository controls could forge passes, so `cacheUse` decides first whether a run may read or write it.
import { z } from 'zod';
import { isCI } from '../core/env.js';
import { readTextSafe, sha256, writeFileSafe } from '../core/safe-fs.js';
import type { CheckUnitResult, Platform, Tier } from '../core/types.js';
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
 * - when git tracks (commits or stages) any file under a `.izzy-ds/cache/`, the cache is off for the run, reads and
 *   writes, with not-run unit `core:cache` naming the first such file. A root outside a git work tree skips the test;
 *   git failing inside one turns the cache off too, with error unit `core:cache`;
 * - in CI (`isCI(env)`), it's read only when IZZY_DS_TRUST_CACHE is '1': a restored cache is only as trustworthy as
 *   whoever could write it. It's still written, so a job that restores it from storage untrusted PRs can't write can
 *   opt in.
 * git isn't asked when the run would neither read nor write.
 */
export async function cacheUse(root: string, env: NodeJS.ProcessEnv, wanted: CacheUse): Promise<{ use: CacheUse; unit?: CheckUnitResult }> {
  const use: CacheUse = { read: wanted.read && (!isCI(env) || env[TRUST_CACHE_ENV] === '1'), write: wanted.write };
  if (!use.read && !use.write) return { use: OFF };
  const ignored = (outcome: 'not-run' | 'error', detail: string) => ({
    use: OFF, unit: { unit: 'core:cache', scope: 'core', stage: 'rendered', outcome, findings: [], detail } satisfies CheckUnitResult,
  });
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
      })
      .strict()
      .optional(),
    suppression: z.object({ marker: z.string(), reason: z.string().optional() }).strict().optional(),
  })
  .strict();

// Only pass and fail are ever cached, so only they are ever accepted back.
const unitResult = z
  .object({
    unit: z.string(),
    scope: z.enum(['core', 'web', 'ios', 'android']),
    stage: z.enum(['freshness', 'spec', 'source', 'rendered']),
    outcome: z.enum(['pass', 'fail']),
    findings: z.array(finding),
    detail: z.string().optional(),
    requires: z.literal('ci-environment').optional(),
  })
  .strict();

const entry = z.object({ version: z.literal(1), key: z.string(), digest: z.string().min(1), results: z.array(unitResult) }).strict();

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
    const copy = plain(JSON.parse(JSON.stringify({ version: 1, key, digest, results })));
    if (copy === REFUSED) return false;
    const checked = entry.safeParse(copy); // rejects error and not-run outcomes
    if (!checked.success) return false;
    await writeFileSafe(root, entryPath(key), JSON.stringify(checked.data));
    return true;
  } catch {
    return false;
  }
}
