import { z } from 'zod';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { isRepoPath, readBytesSafe, readTextCappedNoLink, readTextSafe, resolveInside, sha256, writeFileSafe } from '../../core/safe-fs.js';
import { jsonValueProblem, prettyJson } from '../json.js';
import { MARKER_PATTERN, blockTextProblem } from './blocks.js';
import { printedCli } from '../package.js';
import { withApplyLock } from '../user-dir.js';
import { escapeControls, planDiffHeader, renderPlanDiff } from './diff.js';
import { DIGEST_PATTERN, JOURNAL_PATH, isDirectoryRead, isKitAuthoredPath, isProjectEditPath, tempNameFor } from './paths.js';
import { PLAN_DIFF_PATH, PLAN_PATH, PlanError, type Plan } from './types.js';
import { codeOf, isMissing } from '../errno.js';
import { MANIFEST_PATH, loadManifest } from './manifest.js';
import { expectsEntry, isPlaced, moved, recordSteps } from './recorded.js';

export function planDigest(plan: Omit<Plan, 'digest'>): string {
  const { digest: _ignored, ...rest } = plan as Plan; // a stale digest field never feeds the digest
  return sha256(prettyJson(rest));
}

const repoPath = z.string().refine(isRepoPath, { message: 'must be a repo-relative POSIX path' });
// every path a step names is a project-edit path; a kit create's is also kit-authored (Task 2's paths.ts)
const stepPath = z.string().refine(isProjectEditPath, { message: 'must be a repo-relative path izzy-ds may edit (no aliasing name)' });
const sha256Digest = z.string().regex(DIGEST_PATTERN, { message: 'must be sha256:<64 lowercase hex characters>' });
// issue #224: where a path through a linked folder led when it was planned (recorded.ts compares it with where it leads now)
const place = z.string().refine(isRepoPath, { message: 'must be a repo-relative POSIX path' });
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
    real: place.optional(),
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
    real: place.optional(),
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
      real: place.optional(),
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
  z.strictObject({ kind: z.literal('delete'), path: stepPath, digest: z.string(), description: z.string(), real: place.optional() }),
  // issue #207: the digest a kit file holds, to be recorded, and the manifest's entry the plan was made against
  z.strictObject({
    kind: z.literal('record'),
    path: stepPath.refine(isKitAuthoredPath, { message: 'a kit file needs a kit-authored path' }),
    digest: sha256Digest,
    source: repoPath.nullable(),
    was: z.strictObject({ digest: sha256Digest, source: repoPath.nullable() }),
    real: z.string().min(1), // only ever compared with where the path leads (recorded.ts), never opened
  }),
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
  drafted: z.strictObject({ journal: z.string().nullable(), manifest: z.string().nullable() }).optional(),
};
// A plan without its digest: what finalizePlan checks before hashing.
// Z07: only a remove is bound to the state it was drafted from; another command's plan that carries it is refused (a plan
// file without it, a remove's from before R02 included, still loads)
const draftedOnlyOnRemove = { message: 'only a remove plan is bound to the drafted journal and manifest', path: ['drafted'] };
const draftedFits = (p: { command: string; drafted?: unknown }) => p.drafted === undefined || p.command === 'remove';
export const planBodySchema = z.strictObject(planFields).refine(draftedFits, draftedOnlyOnRemove);
// A plan as plan.json holds it.
export const planSchema = z.strictObject({ ...planFields, digest: z.string() }).refine(draftedFits, draftedOnlyOnRemove);

export { MAX_JSON_DEPTH, jsonValueProblem } from '../json.js';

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
/**
 * Where a planning run's printed commands are read: `cwd`, the folder of the shell that ran it (another folder than the
 * root prints `--root <root>`: printedCli), and `pkgRoot`, the kit's own install (tests).
 */
export interface PrintedFrom {
  cwd?: string;
  pkgRoot?: string;
}
// `<printed> <command> again`: a planning command can't be told from its plan's flags (sync --ref, init --scaffold), so
// the reader is told to give it the same ones (Codex re-check R4-4).
const planAgain = async (root: string, plan: Plan, from: PrintedFrom) =>
  `run ${await printedCli(root, plan.packageDir, from.pkgRoot, from.cwd)} ${plan.command} again, with the options it was run with`;

// With `env` (the per-user folder the planning run recorded the plan in) the publication holds the repo's apply lock and
// the checkout's claim (Codex review A1-1, A1-5): no apply runs while a plan is published, and two planning runs never
// interleave their renames. Under them, in order: `.izzy-ds` must be a real folder, so the claim is in it and nothing is
// written through a link (Codex re-check R1-3); nothing is pending (assertMayPlan: the journal, this user's records, a
// staging folder an apply stopped in before it saved the journal; R1-5); every file the plan read is still what it read
// (`base`); then the diff is rendered from that verified base (R1-1: never from a tree an apply was changing) and both
// files are written, so a diff that can't be rendered leaves neither. A stop between the two renames still leaves a pair
// that doesn't match, which `izzy-ds apply` refuses (assertDiffOfPlan).
export async function writePlan(root: string, plan: Plan, env?: NodeJS.ProcessEnv, from: PrintedFrom = {}): Promise<void> {
  const publish = async () => {
    await assertStateFolderReal(root, plan, from);
    await assertPairDestinations(root, plan, from); // review D03: both checked before either is replaced
    // example finding 1: rendered from the plan as plan.json holds it, the form apply re-renders (assertDiffOfPlan)
    const stored = storedPlan(plan);
    const diff = await renderPlanDiff(root, stored);
    await writeFileSafe(root, PLAN_PATH, prettyJson(stored), { temp: tempNameFor(plan.digest, 'file', PLAN_PATH) });
    await writeFileSafe(root, PLAN_DIFF_PATH, diff, { temp: tempNameFor(plan.digest, 'file', PLAN_DIFF_PATH) });
  };
  if (env === undefined) return publish();
  // loaded here, not at the top: apply.ts imports this module, and journal.ts's schema (built when it loads) needs this
  // module's reversal schema, so a static import back into apply.ts would load journal.ts before it
  const { assertMayPlan, reservedClaim } = await import('./apply.js');
  // S1-3: a dead claim naming a begin that stopped before its staging folder is never taken over by a publication
  await withApplyLock(await realpath(root), env, async () => {
    await assertStateFolderReal(root, plan, from); // first: a linked .izzy-ds holds no claim, and nothing is read through it
    await assertMayPlan(root, env);
    await assertStillPlannable(root, plan, from);
    await assertPairDestinations(root, plan, from);
    // review D03: the digest is recorded once both destinations are known good, and before plan.json is written (a stop
    // part way leaves a temp name the sweep derives from it; Task 3, round 8b)
    const { recordPlan } = await import('./consent.js');
    await recordPlan(root, plan, env);
    await publish();
  }, undefined, reservedClaim(root, env));
}

// `.izzy-ds` must be a real folder before a plan is published into it (R1-3): through a link (even one to another folder
// of the checkout) no checkout claim is held, and the writes would land in its target.
const STATE_DIR = path.posix.dirname(PLAN_PATH);
async function assertStateFolderReal(root: string, plan: Plan, from: PrintedFrom): Promise<void> {
  const abs = path.join(await realpath(root), STATE_DIR);
  const st = await lstat(abs).catch(() => null);
  if (st === null || (st.isDirectory() && !st.isSymbolicLink())) return;
  const what = st.isSymbolicLink() ? `a link to ${await realpath(abs).catch(() => 'nowhere (it dangles)')}` : 'not a folder';
  throw new PlanError('ownership', `${STATE_DIR} is ${what}; izzy-ds writes ${PLAN_PATH} and ${PLAN_DIFF_PATH} only into a real ${STATE_DIR} folder: restore the folder, then ${await planAgain(root, plan, from)}`);
}

// Review D03: plan.json and plan.diff are published as a pair, so each destination is checked before either is written:
// absent or a regular file (writeFileSafe refuses a link or a folder there only when it reaches it, after the first of
// the two was replaced). A crash between the two writes still leaves a mismatched pair; assertDiffOfPlan refuses it at
// apply (the diff's header names another digest) and planning again replaces both.
async function assertPairDestinations(root: string, plan: Plan, from: PrintedFrom): Promise<void> {
  const real = await realpath(root);
  for (const rel of [PLAN_PATH, PLAN_DIFF_PATH]) {
    const st = await lstat(path.join(real, ...rel.split('/'))).catch(() => null);
    if (st === null || st.isFile()) continue;
    const what = st.isSymbolicLink() ? 'a link' : 'not a regular file';
    throw new PlanError('ownership', `${rel} is ${what}; izzy-ds replaces only a regular file there, and wrote neither ${PLAN_PATH} nor ${PLAN_DIFF_PATH}: remove it, then ${await planAgain(root, plan, from)}`);
  }
}

// Under the apply lock, right before a plan is published: nothing began an apply since finalizePlan checked, and every
// file the plan read is still what it read.
async function assertStillPlannable(root: string, plan: Plan, from: PrintedFrom): Promise<void> {
  const cli = () => printedCli(root, plan.packageDir, from.pkgRoot, from.cwd);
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
    if (now !== digest) throw new PlanError('stale', `${escapeControls(p)} changed while it was planned; ${await planAgain(root, plan, from)}`);
  }
  // issue #224: the place of each path that runs through a linked folder
  const seen = new Map();
  const realRoot = await resolveInside(root, '.');
  for (const step of plan.steps.filter(isPlaced)) {
    const why = await moved(root, step, realRoot, seen);
    if (why !== null) throw new PlanError('stale', `${escapeControls(step.path)} ${escapeControls(why)}; ${await planAgain(root, plan, from)}`);
  }
  // review 1, R02: the journal and the manifest a remove was drafted from
  for (const p of await draftedMoved(root, plan)) {
    throw new PlanError('stale', `${p} changed while it was planned; ${await planAgain(root, plan, from)}`);
  }
  // issue #207: the manifest's entry of each file whose digest is to be recorded
  const records = recordSteps(plan);
  if (records.length > 0) {
    const manifest = await loadManifest(root);
    if (!records.every((s) => expectsEntry(manifest, s))) throw new PlanError('stale', `${MANIFEST_PATH} changed while it was planned; ${await planAgain(root, plan, from)}`);
  }
}

/**
 * Throws PlanError('stale') unless `.izzy-ds/plan.diff` is, byte for byte, the diff of `plan` as renderPlanDiff renders it
 * now: a stop between writePlan's two renames, or another planning run, can leave a plan.json beside a diff nobody
 * rendered for it, and an apply without a prompt (an unmarked plan, or --yes) must never apply a plan its reader didn't see
 * (Codex review A1-1, A2-3, A4-1). The header (planDiffHeader) names the plan's digest, and the whole text must match
 * (Codex re-check R1-1): a diff cut short or edited below an intact header is refused too. writePlan renders it from the
 * plan's verified base under the claim, and applyPlan refuses a base that changed, so a diff that still matches shows
 * what the plan applies. `cwd`: the folder of the shell that reads the refusal (printedCli; R4-4).
 */
export async function assertDiffOfPlan(root: string, plan: Plan, pkgRoot?: string, cwd?: string): Promise<void> {
  const from: PrintedFrom = { ...(pkgRoot === undefined ? {} : { pkgRoot }), ...(cwd === undefined ? {} : { cwd }) };
  const again = async () => `${await planAgain(root, plan, from)}, and read the ${PLAN_DIFF_PATH} it writes`;
  // Codex re-check 3 S1-11. Invariant: the stored diff's bytes equal the UTF-8 encoding of the preview rendered now; no
  // decoding stands between them, so an invalid byte that decodes to U+FFFD never passes for the character it replaced
  let stored: Uint8Array;
  try {
    stored = await readBytesSafe(root, PLAN_DIFF_PATH);
  } catch (e) {
    if (!isMissing(e) && !isDirectoryRead(e)) throw e;
    throw new PlanError('stale', `${PLAN_DIFF_PATH} is missing, so nobody has read what ${PLAN_PATH} changes; ${await again()}`);
  }
  const bytes = Buffer.from(stored.buffer, stored.byteOffset, stored.byteLength);
  const header = Buffer.from(`${planDiffHeader(plan)}\n`, 'utf8');
  if (!bytes.subarray(0, header.length).equals(header) && !bytes.equals(header.subarray(0, header.length - 1))) {
    throw new PlanError('stale', `${PLAN_DIFF_PATH} is not the diff of ${PLAN_PATH} (plan ${plan.digest}): another planning run, or one stopped part way, replaced one of them; ${await again()}`);
  }
  if (!bytes.equals(Buffer.from(await renderPlanDiff(root, plan), 'utf8'))) {
    throw new PlanError('stale', `${PLAN_DIFF_PATH} doesn't show what ${PLAN_PATH} (plan ${plan.digest}) changes: it was edited or cut short, or a file it shows changed since; ${await again()}`);
  }
}

/**
 * `plan` in the one form every reader of plan.json gets: written as plan.json holds it (keys sorted, undefined dropped)
 * and parsed as readPlan parses it. Example finding 1: the diff a planning run writes, the diff apply re-renders and the
 * bytes apply writes all come from this form, so key order (a set-platform-config patch's above all) never differs
 * between them. The digest is unchanged: planDigest hashes the same sorted text.
 */
export function storedPlan(plan: Plan): Plan {
  return planSchema.parse(JSON.parse(prettyJson(plan))) as Plan;
}

export async function readPlan(root: string): Promise<Plan> {
  let text: string;
  try {
    text = await readTextSafe(root, PLAN_PATH);
  } catch (e) {
    if (codeOf(e) === 'ENOENT') throw new PlanError('missing', `${PLAN_PATH} does not exist; run a planning command first`);
    throw e;
  }
  return parsePlan(text);
}

/** The most of a plan.json a rollback reads for its notes (issue #139). */
export const PLAN_NOTE_MAX = 16 * 1024 * 1024;
/** plan.json as readPlan reads it, or null for one that is linked, longer than PLAN_NOTE_MAX or no plan: for a note only. */
export async function readPlanForNote(root: string): Promise<Plan | null> {
  try {
    const { text, tooLarge } = await readTextCappedNoLink(root, PLAN_PATH, PLAN_NOTE_MAX);
    return tooLarge ? null : parsePlan(text);
  } catch {
    return null;
  }
}

function parsePlan(text: string): Plan {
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

/** The state digests a plan's `drafted` binds (R02): the journal's and the manifest's now (null: absent). */
export async function draftedState(root: string): Promise<{ journal: string | null; manifest: string | null }> {
  const digest = async (rel: string) => {
    try {
      return sha256(await readBytesSafe(root, rel));
    } catch (e) {
      if (isMissing(e)) return null;
      throw e;
    }
  };
  return { journal: await digest(JOURNAL_PATH), manifest: await digest(MANIFEST_PATH) };
}
/**
 * The state files that moved since `plan` was drafted (R02); none for a plan without `drafted`. `journal`: the digest of the
 * journal the caller has read and will write over (issue #234); without it, the one on disk now.
 */
export async function draftedMoved(root: string, plan: Plan, journal?: string | null): Promise<string[]> {
  if (plan.drafted === undefined) return [];
  const now = { ...(await draftedState(root)), ...(journal === undefined ? {} : { journal }) };
  return [...(now.journal === plan.drafted.journal ? [] : [JOURNAL_PATH]), ...(now.manifest === plan.drafted.manifest ? [] : [MANIFEST_PATH])];
}
