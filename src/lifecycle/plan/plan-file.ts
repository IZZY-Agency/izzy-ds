import { z } from 'zod';
import { realpath } from 'node:fs/promises';
import { isRepoPath, readBytesSafe, readTextSafe, sha256, writeFileSafe } from '../../core/safe-fs.js';
import { prettyJson } from '../json.js';
import { MARKER_PATTERN, blockTextProblem } from './blocks.js';
import { cliCommand } from '../package.js';
import { withApplyLock } from '../user-dir.js';
import { escapeControls, planDiffHeader, renderPlanDiff } from './diff.js';
import { JOURNAL_PATH, isDirectoryRead, isKitAuthoredPath, isProjectEditPath, tempNameFor } from './paths.js';
import { PLAN_DIFF_PATH, PLAN_PATH, PlanError, type Plan } from './types.js';
import { codeOf, isMissing } from '../errno.js';

export function planDigest(plan: Omit<Plan, 'digest'>): string {
  const { digest: _ignored, ...rest } = plan as Plan; // a stale digest field never feeds the digest
  return sha256(prettyJson(rest));
}

const repoPath = z.string().refine(isRepoPath, { message: 'must be a repo-relative POSIX path' });
// every path a step names is a project-edit path; a kit create's is also kit-authored (Task 2's paths.ts)
const stepPath = z.string().refine(isProjectEditPath, { message: 'must be a repo-relative path izzy-ds may edit (no aliasing name)' });
const platform = z.enum(['web', 'ios', 'android']);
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

// The deepest nesting a plan, journal or manifest value may have (the depth the kit's JSON readers allow elsewhere).
export const MAX_JSON_DEPTH = 256;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * The first problem with a parsed JSON value from the repository, as `<dotted path>: <message>`, or null: a forbidden
 * key (`__proto__`, `constructor`, `prototype`, as findPoisonedKey finds them, in the same order), or nesting deeper than
 * MAX_JSON_DEPTH. One iterative walk, each node visited once with a link to its parent (Codex review A1-11: the recursive
 * walk copied the ancestor path at every level, quadratic, and overflowed the stack on a deep value before any check).
 */
export function jsonValueProblem(value: unknown): string | null {
  interface Node { value: unknown; key: string | null; parent: Node | null; depth: number }
  const pathOf = (n: Node, last?: string): string => {
    const parts: string[] = last === undefined ? [] : [last];
    for (let at: Node | null = n; at !== null && at.key !== null; at = at.parent) parts.push(at.key);
    parts.reverse();
    return parts.length > 12 ? `${parts.slice(0, 12).join('.')}.…` : parts.join('.') || '(root)';
  };
  const stack: Node[] = [{ value, key: null, parent: null, depth: 0 }];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (n.value === null || typeof n.value !== 'object') continue;
    if (n.depth >= MAX_JSON_DEPTH) return `${pathOf(n)}: nested deeper than ${MAX_JSON_DEPTH} levels`;
    const children: Node[] = [];
    if (Array.isArray(n.value)) {
      for (let i = 0; i < n.value.length; i++) children.push({ value: n.value[i], key: String(i), parent: n, depth: n.depth + 1 });
    } else {
      for (const k of Object.keys(n.value)) {
        if (FORBIDDEN_KEYS.has(k)) return `${pathOf(n, k)}: forbidden key`;
        children.push({ value: (n.value as Record<string, unknown>)[k], key: k, parent: n, depth: n.depth + 1 });
      }
    }
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!); // first child on top: source order
  }
  return null;
}

/** The first problem with a parsed plan (forbidden keys and depth first, then the schema) as `<field>: <message>`, or null. */
export function planShapeProblem(json: unknown, shape: typeof planSchema | typeof planBodySchema = planSchema): string | null {
  const problem = jsonValueProblem(json);
  if (problem) return problem;
  const parsed = shape.safeParse(json);
  if (parsed.success) return null;
  const issue = parsed.error.issues[0]!;
  return `${issue.path.join('.') || '(root)'}: ${issue.message}`;
}

// Each under the temp name derived from the plan (round 8, row 6): a run stopped part way leaves one the next writePlan
// of that plan replaces, and an apply of it sweeps by that name.
// The diff is rendered before either file is written, so a diff that can't be rendered leaves neither. With `env` (the
// per-user folder the planning run recorded the plan in) the two writes hold the repo's apply lock (Codex review A1-1,
// A1-5): no apply runs while a plan is published, and two planning runs never interleave their renames; under it the plan
// is refused when an apply began meanwhile (the journal's `pending`) or a file it planned from changed since (`base`).
// A stop between the two renames still leaves a pair that doesn't match: plan.diff names its plan's digest in its first
// line (planDiffHeader), and `izzy-ds apply` refuses a plan.json whose plan.diff names another (assertDiffOfPlan).
export async function writePlan(root: string, plan: Plan, env?: NodeJS.ProcessEnv): Promise<void> {
  const diff = await renderPlanDiff(root, plan);
  const publish = async () => {
    await writeFileSafe(root, PLAN_PATH, prettyJson(plan), { temp: tempNameFor(plan.digest, 'file', PLAN_PATH) });
    await writeFileSafe(root, PLAN_DIFF_PATH, diff, { temp: tempNameFor(plan.digest, 'file', PLAN_DIFF_PATH) });
  };
  if (env === undefined) return publish();
  await withApplyLock(await realpath(root), env, async () => {
    await assertStillPlannable(root, plan);
    await publish();
  });
}

// Under the apply lock, right before a plan is published: nothing began an apply since finalizePlan checked, and every
// file the plan read is still what it read.
async function assertStillPlannable(root: string, plan: Plan): Promise<void> {
  const cli = () => cliCommand(root, plan.packageDir);
  let journal: string | null = null;
  try {
    journal = await readTextSafe(root, JOURNAL_PATH);
  } catch (e) {
    if (!isMissing(e)) throw e;
  }
  if (journal !== null) {
    let pending: unknown;
    try {
      pending = (JSON.parse(journal) as { pending?: unknown } | null)?.pending;
    } catch {
      throw new PlanError('invalid', `${JOURNAL_PATH} changed while this plan was made and is no longer valid JSON; run ${await cli()} apply --rollback`);
    }
    if (pending !== null && pending !== undefined) throw new PlanError('pending', `an interrupted apply is pending; run ${await cli()} apply --rollback`);
  }
  for (const [p, digest] of Object.entries(plan.base)) {
    let now: string | null = null;
    try {
      now = sha256(await readBytesSafe(root, p));
    } catch (e) {
      if (!isMissing(e) && !isDirectoryRead(e)) throw e;
      if (isDirectoryRead(e)) now = 'a folder';
    }
    if (now !== digest) throw new PlanError('stale', `${escapeControls(p)} changed while it was planned; run ${await cli()} ${plan.command} again`);
  }
}

/**
 * Throws PlanError('stale') unless `.izzy-ds/plan.diff` is the diff of `plan` (its first line planDiffHeader(plan)): a
 * stop between writePlan's two renames, or another planning run, can leave a plan.json beside a diff nobody rendered for
 * it, and an apply without a prompt (an unmarked plan, or --yes) must never apply a plan its reader didn't see (Codex
 * review A1-1, A2-3, A4-1).
 */
export async function assertDiffOfPlan(root: string, plan: Plan, pkgRoot?: string): Promise<void> {
  const again = async () => `run ${await cliCommand(root, plan.packageDir, pkgRoot)} ${plan.command} again and read the ${PLAN_DIFF_PATH} it writes`;
  let text: string;
  try {
    text = await readTextSafe(root, PLAN_DIFF_PATH);
  } catch (e) {
    if (!isMissing(e) && !isDirectoryRead(e)) throw e;
    throw new PlanError('stale', `${PLAN_DIFF_PATH} is missing, so nobody has read what ${PLAN_PATH} changes; ${await again()}`);
  }
  const first = text.slice(0, text.indexOf('\n') === -1 ? text.length : text.indexOf('\n'));
  if (first !== planDiffHeader(plan)) {
    throw new PlanError('stale', `${PLAN_DIFF_PATH} is not the diff of ${PLAN_PATH} (plan ${plan.digest}): another planning run, or one stopped part way, replaced one of them; ${await again()}`);
  }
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
