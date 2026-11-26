import { z } from 'zod';
import { isRepoPath, readTextSafe, sha256, writeFileSafe } from '../../core/safe-fs.js';
import { findPoisonedKey, prettyJson } from '../json.js';
import { MARKER_PATTERN, blockTextProblem } from './blocks.js';
import { renderPlanDiff } from './diff.js';
import { isKitAuthoredPath, isProjectEditPath, tempNameFor } from './paths.js';
import { PLAN_DIFF_PATH, PLAN_PATH, PlanError, type Plan } from './types.js';
import { codeOf } from '../errno.js';

export function planDigest(plan: Omit<Plan, 'digest'>): string {
  const { digest: _ignored, ...rest } = plan as Plan; // a stale digest field never feeds the digest
  return sha256(prettyJson(rest));
}

const repoPath = z.string().refine(isRepoPath, { message: 'must be a repo-relative POSIX path' });
// every path a step names is a project-edit path; a kit create's is also kit-authored (Task 2's paths.ts)
const stepPath = z.string().refine(isProjectEditPath, { message: 'must be a repo-relative path izzy-ds may edit (no aliasing name)' });
const platform = z.enum(['web', 'ios', 'android']);
const level = z.enum(['observe', 'baseline', 'strict']);
const globList = z.array(z.string());

// Shared with the journal (journal.ts), whose edits carry the same reversals.
export const reversalSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('json-unset'), pointer: z.array(z.string()), value: z.unknown(), created: z.array(z.array(z.string()).min(1)).optional() }),
  z.strictObject({ kind: z.literal('json-hook-strip'), marker: z.string(), created: z.array(z.array(z.string()).min(1)).optional() }),
]);
const reversal = reversalSchema;

const step = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('create'),
    path: stepPath,
    contents: z.string(),
    owner: z.enum(['project', 'generated', 'kit']),
    source: z.string().optional(),
    reverse: reversal.optional(),
  }).superRefine((st, ctx) => {
    if (st.owner === 'kit' && !isKitAuthoredPath(st.path)) ctx.addIssue({ code: 'custom', path: ['path'], message: 'a kit file needs a kit-authored path' });
  }),
  z.strictObject({
    kind: z.literal('integrate'),
    path: stepPath,
    before: z.string(),
    after: z.string(),
    description: z.string(),
    reverse: reversal.optional(),
  }),
  z
    .strictObject({
      kind: z.literal('managed-block'),
      path: stepPath,
      marker: z.string().regex(MARKER_PATTERN, { message: `must match ${MARKER_PATTERN.source}` }),
      block: z.string(),
      reverse: reversal.optional(),
      confirm: z.literal('needs-confirmation').optional(),
      expect: z.string().optional(),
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
  z.strictObject({ kind: z.literal('delete'), path: stepPath, digest: z.string(), description: z.string() }),
]);

const planFields = {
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
};
// A plan without its digest: what finalizePlan checks before hashing.
export const planBodySchema = z.strictObject(planFields);
// A plan as plan.json holds it.
export const planSchema = z.strictObject({ ...planFields, digest: z.string() });

/** The first problem with a parsed plan (forbidden keys first, then the schema) as `<field>: <message>`, or null. */
export function planShapeProblem(json: unknown, shape: typeof planSchema | typeof planBodySchema = planSchema): string | null {
  const poisoned = findPoisonedKey(json);
  if (poisoned) return `${poisoned}: forbidden key`;
  const parsed = shape.safeParse(json);
  if (parsed.success) return null;
  const issue = parsed.error.issues[0]!;
  return `${issue.path.join('.') || '(root)'}: ${issue.message}`;
}

// Each under the temp name derived from the plan (round 8, row 6): a run stopped part way leaves one the next writePlan
// of that plan replaces, and an apply of it sweeps by that name.
// The diff is rendered before either file is written, so a diff that can't be rendered leaves neither.
export async function writePlan(root: string, plan: Plan): Promise<void> {
  const diff = await renderPlanDiff(root, plan);
  await writeFileSafe(root, PLAN_PATH, prettyJson(plan), { temp: tempNameFor(plan.digest, 'file', PLAN_PATH) });
  await writeFileSafe(root, PLAN_DIFF_PATH, diff, { temp: tempNameFor(plan.digest, 'file', PLAN_DIFF_PATH) });
}

export async function readPlan(root: string): Promise<Plan> {
  let text: string;
  try {
    text = await readTextSafe(root, PLAN_PATH);
  } catch (e) {
    if (codeOf(e) === 'ENOENT') throw new PlanError('missing', `${PLAN_PATH} does not exist; run a planning command first`);
    throw e;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new PlanError('invalid', `${PLAN_PATH} is not valid JSON: ${(e as Error).message}`);
  }
  const problem = planShapeProblem(json);
  if (problem) throw new PlanError('invalid', `${PLAN_PATH}: ${problem}`);
  const plan = planSchema.parse(json) as Plan;
  const { digest, ...rest } = plan;
  if (planDigest(rest) !== digest) {
    throw new PlanError('tampered', `${PLAN_PATH} does not match its digest; it was edited after planning. Plan again.`);
  }
  return plan;
}
