// Consent to apply a plan (Task 2, round 8, R7-4). plan.json is repo content: a commit can plant one, and an edit can
// drop a step's `needs-confirmation` mark and recompute the digest. So a plan counts only when this machine's user made
// it (a per-user record beside pending.json, outside every repo), the developer's consent is bound to the digest they
// confirmed, and the mark is re-derived from the disk at apply time. Tasks 3, 12-16 call these.
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { readTextSafe, writeFileSafe } from '../../core/safe-fs.js';
import { prettyJson } from '../json.js';
import { planRecordPath } from '../user-dir.js';
import { BlockError, findBlock } from './blocks.js';
import { CONFIRMING, confirmationFor, type Confirmation } from './finalize.js';
import { isRegeneratedKitBlock } from './ownership.js';
import { DIGEST_PATTERN } from './paths.js';
import { PlanError, type ApplyStep, type Plan } from './types.js';

// Plans kept per repo: enough for a few planning runs between applies.
const KEPT_PER_REPO = 20;
const recordSchema = z.strictObject({
  version: z.literal(1),
  plans: z.record(z.string(), z.array(z.string().regex(DIGEST_PATTERN)).max(KEPT_PER_REPO)),
});
type PlanRecord = z.infer<typeof recordSchema>;

const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code ?? '';

// The record, or an empty one when it is absent or unreadable (a broken record vouches for nothing).
async function readRecord(file: string): Promise<PlanRecord> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    if (['ENOENT', 'ENOTDIR'].includes(codeOf(e))) return { version: 1, plans: Object.create(null) as PlanRecord['plans'] };
    throw e;
  }
  try {
    const parsed = recordSchema.safeParse(JSON.parse(text));
    if (parsed.success) return parsed.data;
  } catch {
    // not JSON
  }
  return { version: 1, plans: Object.create(null) as PlanRecord['plans'] };
}

// Writes `text` to the absolute `file` with writeFileSafe, from the deepest folder on its path that exists (so the
// per-user folder is created when it is missing).
async function writeOutside(file: string, text: string): Promise<void> {
  let base = path.dirname(file);
  for (;;) {
    try {
      if ((await stat(base)).isDirectory()) break;
    } catch (e) {
      if (!['ENOENT', 'ENOTDIR'].includes(codeOf(e))) throw e;
    }
    const parent = path.dirname(base);
    if (parent === base) throw new Error(`cannot create the per-user izzy-ds folder for ${file}`);
    base = parent;
  }
  await writeFileSafe(base, path.relative(base, file).split(path.sep).join('/'), text);
}

/**
 * Records `plan.digest` as made by izzy-ds for `root` on this machine. Every planning run calls it right after
 * `writePlan` (Tasks 12-16); `env` is for tests (XDG_CONFIG_HOME).
 */
export async function recordPlan(root: string, plan: Plan, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const file = planRecordPath(env);
  const realRoot = await realpath(root);
  const record = await readRecord(file);
  const kept = (Object.hasOwn(record.plans, realRoot) ? record.plans[realRoot]! : []).filter((d) => d !== plan.digest);
  const plans = Object.create(null) as PlanRecord['plans'];
  for (const [repo, digests] of Object.entries(record.plans)) if (repo !== realRoot) plans[repo] = digests;
  Object.defineProperty(plans, realRoot, { value: [...kept, plan.digest].slice(-KEPT_PER_REPO), enumerable: true, writable: true, configurable: true });
  await writeOutside(file, prettyJson({ version: 1, plans }));
}

/**
 * Throws PlanError('tampered') unless this machine's user made `plan` for `root` (recordPlan): a planted plan.json, or
 * one edited with its digest recomputed, is refused. applyPlan (Task 3) calls it first.
 */
export async function assertPlanMadeHere(root: string, plan: Plan, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const record = await readRecord(planRecordPath(env));
  const realRoot = await realpath(root);
  const digests = Object.hasOwn(record.plans, realRoot) ? record.plans[realRoot]! : [];
  if (!digests.includes(plan.digest)) throw new PlanError('tampered', 'plan.json was not made by izzy-ds on this machine; re-run the command');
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
 * disk and doesn't hold the step's `expect` text (or has none) needs consent. A remove plan always does.
 */
export async function applyConfirmation(root: string, plan: Plan, opts: { isTTY: boolean; yes: boolean }): Promise<Confirmation> {
  const rederived = new Set<ApplyStep>();
  if (CONFIRMING.has(plan.command)) {
    for (const step of plan.steps) {
      if (step.kind !== 'managed-block' || !isRegeneratedKitBlock(step.path, step.marker)) continue;
      let text: string;
      try {
        text = await readTextSafe(root, step.path);
      } catch (e) {
        if (['ENOENT', 'ENOTDIR'].includes(codeOf(e))) continue;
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
      const expected = step.expect?.replace(/\r\n/g, '\n').replace(/\n$/, '');
      if (found && (expected === undefined || found.content !== expected)) rederived.add(step);
    }
  }
  return confirmationFor(plan, (st) => rederived.has(st) || (st.kind !== 'delete' && 'confirm' in st && st.confirm === 'needs-confirmation'), opts);
}
