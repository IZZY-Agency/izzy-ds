// The rendered-result cache. A hit is a promise that nothing the result depends on has changed, so the entry holds
// the full key and the input digest and both must match exactly. Anything unreadable, malformed or unexpected is a
// miss: the cache can make a run faster, never wrong and never blocked. Only `pass` and `fail` results are stored
// (v1 caches the rendered stage only; source rules always run). The caller never reads it for the nightly tier.
import { z } from 'zod';
import { readTextSafe, sha256, writeFileSafe } from '../core/safe-fs.js';
import type { CheckUnitResult, Platform, Tier } from '../core/types.js';

export const CACHE_DIR = '.izzy-ds/cache';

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
