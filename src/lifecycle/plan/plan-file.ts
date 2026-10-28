import { z } from 'zod';
import { isRepoPath, readTextSafe, sha256, writeFileSafe } from '../../core/safe-fs.js';
import { prettyJson } from '../json.js';
import { MARKER_PATTERN, blockTextProblem } from './blocks.js';
import { renderPlanDiff } from './diff.js';
import { PLAN_DIFF_PATH, PLAN_PATH, PlanError, type Plan } from './types.js';

export function planDigest(plan: Omit<Plan, 'digest'>): string {
  const { digest: _ignored, ...rest } = plan as Plan; // a stale digest field never feeds the digest
  return sha256(prettyJson(rest));
}

const repoPath = z.string().refine(isRepoPath, { message: 'must be a repo-relative POSIX path' });
const platform = z.enum(['web', 'ios', 'android']);
const level = z.enum(['observe', 'baseline', 'strict']);
const globList = z.array(z.string());

const reversal = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('json-unset'), pointer: z.array(z.string()), value: z.unknown() }),
  z.strictObject({ kind: z.literal('json-hook-strip'), marker: z.string() }),
]);

const step = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('create'),
    path: repoPath,
    contents: z.string(),
    owner: z.enum(['project', 'generated', 'kit']),
    source: z.string().optional(),
    reverse: reversal.optional(),
  }),
  z.strictObject({
    kind: z.literal('integrate'),
    path: repoPath,
    before: z.string(),
    after: z.string(),
    description: z.string(),
    reverse: reversal.optional(),
  }),
  z
    .strictObject({
      kind: z.literal('managed-block'),
      path: repoPath,
      marker: z.string().regex(MARKER_PATTERN, { message: `must match ${MARKER_PATTERN.source}` }),
      block: z.string(),
      reverse: reversal.optional(),
    })
    .superRefine((st, ctx) => {
      const problem = blockTextProblem(st.block, st.path);
      if (problem) ctx.addIssue({ code: 'custom', path: ['block'], message: problem });
    }),
  z.strictObject({ kind: z.literal('run'), command: z.array(z.string()).min(1), description: z.string(), reverse: reversal.optional() }),
  z.strictObject({
    kind: z.literal('set-platform-config'),
    platform,
    patch: z.strictObject({
      source: globList.optional(),
      generated: globList.optional(),
      components: globList.optional(),
      galleries: globList.optional(),
      translations: globList.optional(),
      options: z.unknown().optional(),
    }),
    reverse: reversal.optional(),
  }),
  z.strictObject({ kind: z.literal('delete'), path: repoPath, digest: z.string(), description: z.string() }),
]);

const schema = z.strictObject({
  version: z.literal(1),
  command: z.enum(['init', 'adopt', 'sync', 'update', 'migrate', 'remove']),
  phase: z.string(),
  kitVersion: z.string(),
  createdAt: z.string(),
  packageManager: z.enum(['npm', 'pnpm', 'yarn-classic', 'yarn-berry']).nullable(),
  packageDir: z.string().refine((p) => p === '.' || isRepoPath(p), { message: 'must be "." or a repo-relative POSIX directory' }),
  steps: z.array(step),
  conflicts: z.array(z.strictObject({ path: repoPath, reason: z.string() })),
  hooks: z.array(
    z.strictObject({
      agent: z.enum(['claude-code', 'codex', 'cursor']),
      owner: z.enum(['izzy-ds', 'impeccable']),
      file: repoPath,
      event: z.string(),
      matcher: z.string().nullable(),
      command: z.string(),
      timeout: z.number(),
    }),
  ),
  notes: z.array(z.string()),
  next: z.array(z.string()),
  base: z.record(repoPath, z.string().nullable()),
  digest: z.string(),
});

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
// Path of the first forbidden object key anywhere in the value, or null.
function findPoisonedKey(value: unknown, at: string[]): string | null {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const r = findPoisonedKey(value[i], [...at, String(i)]);
      if (r) return r;
    }
  } else if (value !== null && typeof value === 'object') {
    for (const k of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(k)) return [...at, k].join('.');
      const r = findPoisonedKey((value as Record<string, unknown>)[k], [...at, k]);
      if (r) return r;
    }
  }
  return null;
}

export async function writePlan(root: string, plan: Plan): Promise<void> {
  await writeFileSafe(root, PLAN_PATH, prettyJson(plan));
  await writeFileSafe(root, PLAN_DIFF_PATH, await renderPlanDiff(root, plan));
}

export async function readPlan(root: string): Promise<Plan> {
  let text: string;
  try {
    text = await readTextSafe(root, PLAN_PATH);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new PlanError('missing', `${PLAN_PATH} does not exist; run a planning command first`);
    throw e;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new PlanError('invalid', `${PLAN_PATH} is not valid JSON: ${(e as Error).message}`);
  }
  const poisoned = findPoisonedKey(json, []);
  if (poisoned) throw new PlanError('invalid', `${PLAN_PATH}: ${poisoned}: forbidden key`);
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new PlanError('invalid', `${PLAN_PATH}: ${issue.path.join('.') || '(root)'}: ${issue.message}`);
  }
  const { digest, ...rest } = parsed.data;
  if (planDigest(rest as Omit<Plan, 'digest'>) !== digest) {
    throw new PlanError('tampered', `${PLAN_PATH} does not match its digest; it was edited after planning. Plan again.`);
  }
  return parsed.data as Plan;
}
