// Consent to apply a plan (Task 2, round 8, R7-4). plan.json is repo content: a commit can plant one, and an edit can
// drop a step's `needs-confirmation` mark and recompute the digest. So a plan counts only when this machine's user made
// it (a per-user record beside pending.json, outside every repo), the developer's consent is bound to the digest they
// confirmed, and the mark is re-derived from the disk at apply time. Tasks 3, 12-16 call these.
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { readTextSafe } from '../../core/safe-fs.js';
import { prettyJson } from '../json.js';
import { printedCli } from '../package.js';
import { assertStateDirOutside, checkUserStateFile, ensureUserStateDir, mayUse, planRecordPath, userStateDir, userStateDirIfAny, withUserStateLock, writeUserStateFile } from '../user-dir.js';
import { BlockError, asFound, findBlock } from './blocks.js';
import { CONFIRMING, confirmationFor, type Confirmation } from './finalize.js';
import { isRegeneratedKitBlock } from './ownership.js';
import { DIGEST_PATTERN } from './paths.js';
import { PlanError, type ApplyStep, type Plan } from './types.js';
import { isMissing } from '../errno.js';

// Plans kept per repo: enough for a few planning runs between applies.
const KEPT_PER_REPO = 20;
const recordSchema = z.strictObject({
  version: z.literal(1),
  root: z.string(),
  digests: z.array(z.string().regex(DIGEST_PATTERN)).max(KEPT_PER_REPO),
});


// The digests recorded for `realRoot` in its record file (round 9: one file per repo). The file must pass
// checkUserStateFile (a regular file, the user's own, writable by nobody else) or PlanError('user-dir') is thrown; an
// absent file, one that isn't a record, or one for another repo, vouches for nothing.
async function recordedDigests(dir: string, realRoot: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  const file = planRecordPath(realRoot, env);
  if ((await checkUserStateFile(file, undefined, undefined, env)) === 'absent') return [];
  let text: string;
  try {
    text = await readTextSafe(dir, path.basename(file));
  } catch (e) {
    if (isMissing(e)) return [];
    throw e;
  }
  try {
    const parsed = recordSchema.safeParse(JSON.parse(text));
    if (parsed.success && parsed.data.root === realRoot) return parsed.data.digests;
  } catch {
    // not JSON
  }
  return [];
}

/**
 * Records `plan.digest` as made by izzy-ds for `root` on this machine, in the repo's own record file in the per-user
 * folder (ensureUserStateDir: 0700, the user's own). The update holds withUserStateLock and writes through
 * writeUserStateFile (writeFileSafe's temp file and rename, then mode 0600 under any umask), so concurrent planning runs
 * lose no digest. Every planning run calls it right before `writePlan` (Tasks 9, 12-16; Task 3, round 8b): a run stopped
 * part way through writing plan.json or plan.diff then leaves a temp name derived from a recorded digest, which Task 3's
 * sweep removes (plansMadeHere). `env` is for tests (XDG_CONFIG_HOME).
 */
export async function recordPlan(root: string, plan: Plan, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const realRoot = await realpath(root);
  await assertStateDirOutside(realRoot, env); // never a record the checkout itself could hold (Codex review A1-3)
  const dir = await ensureUserStateDir(env);
  const name = path.basename(planRecordPath(realRoot, env));
  await withUserStateLock(dir, name, async (lockDir) => {
    const kept = (await recordedDigests(dir, realRoot, env)).filter((d) => d !== plan.digest);
    // staged in the lock folder and renamed into place: a killed run leaves nothing in the state folder (round 2, M-1)
    await writeUserStateFile(name, prettyJson({ version: 1, root: realRoot, digests: [...kept, plan.digest].slice(-KEPT_PER_REPO) }), env, undefined, lockDir);
  });
}

/**
 * The digests recordPlan recorded for `root` (at most 20), read only (Task 3, round 8b: the sweep removes their temp names
 * by exact name). Nothing is made or changed: none when the per-user folder is absent, a link, not a folder or (off
 * Windows) another user's, when mayUse refuses it (round 16, row 5), or when the record fails checkUserStateFile; such a
 * record vouches for nothing.
 */
export async function plansMadeHere(root: string, env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  try {
    const dir = userStateDir(env);
    await assertStateDirOutside(await realpath(root), env); // Codex review A1-3: none inside the checkout
    await mayUse(env); // round 16, row 5: as every reader that vouches for a record, a folder mayUse refuses vouches for none
    const st = await lstat(dir);
    if (!st.isDirectory()) return [];
    const uid = process.getuid?.();
    if (process.platform !== 'win32' && uid !== undefined && st.uid !== uid) return [];
    return await recordedDigests(dir, await realpath(root), env);
  } catch {
    return [];
  }
}

/**
 * Throws PlanError('tampered') unless this machine's user made `plan` for `root` (recordPlan): a planted plan.json, or
 * one edited with its digest recomputed, is refused; a record file that fails checkUserStateFile is PlanError('user-dir').
 * applyPlan (Task 3) and applyConfirmation call it first.
 */
export async function assertPlanMadeHere(root: string, plan: Plan, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  // a record in a folder another user owns, or can swap, vouches for nothing; read only (Task 3, round 14, row 2): no
  // folder is made, and a missing one holds no record
  const realRoot = await realpath(root);
  await assertStateDirOutside(realRoot, env); // Codex review A1-3: a folder in the checkout vouches for nothing
  const dir = await userStateDirIfAny(env);
  if (dir === null || !(await recordedDigests(dir, realRoot, env)).includes(plan.digest)) {
    throw new PlanError('tampered', 'plan.json was not made by izzy-ds on this machine; re-run the command');
  }
}

/**
 * Throws PlanError('tampered') unless `plan` is the one the developer confirmed (`confirmedDigest`): a plan.json swapped
 * after the prompt is refused. applyPlan (Task 3) takes the digest the CLI confirmed and checks the plan it applies.
 */
export function assertConfirmedPlan(plan: Plan, confirmedDigest: string): void {
  if (plan.digest !== confirmedDigest) throw new PlanError('tampered', 'plan.json changed after it was confirmed; re-run the command');
}

/**
 * What applying `plan` needs from the developer, with the mark re-derived from the disk (round 8, R7-4 d): besides the
 * steps marked `needs-confirmation`, an init/adopt/sync/update managed block on a regenerated kit block that exists on
 * disk and doesn't hold the step's `expect` text (or has none) needs consent, unless it already holds the step's own
 * `block` (the step replaces nothing then: a resumed apply wrote it). A remove plan always does. It first checks
 * that this machine's user made `plan` (assertPlanMadeHere), so a forged plan's `expect` is never trusted (round 9, M-5).
 * A refusal names `printedCli(root, plan.packageDir, opts.pkgRoot, opts.cwd)` for the command to run (fix 2b, R3-4).
 */
export async function applyConfirmation(
  root: string,
  plan: Plan,
  opts: { isTTY: boolean; yes: boolean; pkgRoot?: string; cwd?: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<Confirmation> {
  await assertPlanMadeHere(root, plan, env);
  const rederived = new Set<ApplyStep>();
  if (CONFIRMING.has(plan.command)) {
    for (const step of plan.steps) {
      if (step.kind !== 'managed-block' || !isRegeneratedKitBlock(step.path, step.marker)) continue;
      let text: string;
      try {
        text = await readTextSafe(root, step.path);
      } catch (e) {
        if (isMissing(e)) continue;
        throw e;
      }
      let found: ReturnType<typeof findBlock>;
      try {
        found = findBlock(text, step.path, step.marker);
      } catch (e) {
        if (!(e instanceof BlockError)) throw e;
        rederived.add(step); // unbalanced markers: nothing the kit can vouch for
        continue;
      }
      // A block that already holds the step's own text replaces nothing: a resumed apply wrote it (Task 3).
      if (found && found.content === asFound(step.block)) continue;
      const expected = step.expect === undefined ? undefined : asFound(step.expect);
      if (found && (expected === undefined || found.content !== expected)) rederived.add(step);
    }
  }
  // the refusal names a pinned izzy-ds (fix 2b) as the shell at opts.cwd runs it: with --root when that shell would reach
  // another project's plan (Codex re-check R2-7, R3-4: from checkout A, `--root ../B apply`'s retry must not apply A's)
  const cli = await printedCli(root, plan.packageDir, opts.pkgRoot, opts.cwd);
  return confirmationFor(plan, (st) => rederived.has(st) || (st.kind !== 'delete' && 'confirm' in st && st.confirm === 'needs-confirmation'), { isTTY: opts.isTTY, yes: opts.yes, cli, edited: (st) => rederived.has(st) });
}
