// The apply engine (spec §9.3, §9.5): the one place a plan changes a user's repo. A plan is applied only when this
// machine's user made it, it is the plan the developer confirmed, the consent it needs is re-derived from the disk,
// it was made by this izzy-ds version, and every file it touches still holds what it held at plan time. The steps run
// as one staged, journaled transaction: every touched file is copied to `.izzy-ds/staging/<hex>/` first, each step is
// recorded done in the journal's `pending`, a failure restores the copies, and a run killed half-way is resumed (or
// rolled back) by the next `izzy-ds apply` (or `--rollback`).
//
// After a stop, `izzy-ds apply --rollback` finishes in one run (round 10, row 1): what it can't safely undo is kept,
// listed with its reason and its copy from before the apply, and never touched: a file whose path led through a link that
// leads elsewhere now is one of them, and is not even read there (issue #224, placeCheck).
// Round 11: a resume needs every staged copy (resumeCopies); a rollback records its kept list per user before it clears the
// journal, and a stop anywhere in its clean-up is finished by the next --rollback (finishCleanUp); and before any write, everything a run will write to or
// remove must be the user's own (assertOwnState). Round 12: a rollback never refuses over a copy (rollbackCopies); a
// transaction belongs to the uid that began it, root never starts work in a repo another uid owns, and what root writes
// for its own transaction gets the owner of the folder that holds it (assertMayRun, ownLikeFolder). Round 15: one decision
// per question, asked by every caller: whose a transaction is (ownerOf: me, other or lost, from the recorded uid and the
// recorded per-user folder's identity), and whether this run may use its per-user folder (user-dir.ts, mayUse).
//
// The five known limits, the only exceptions to "the apply never touches team content": identical bytes (the content
// guard, at `decide` in restore); an empty folder made in mkdirSafe's rename instant (safe-fs); a placed folder's inode
// reused with no birth time (samePlaced); edits made while a run step runs (the run step in applyLocked); and a re-made
// begin-time folder whose inode is reused (sameId).
//
// A transaction found only in repo content is never trusted (Task 2, fix-round ruling C1): beginTransaction also
// records it per user, outside every repo (pendingRecordPath, keyed by the repo's real path), with the digest of every
// copy, and only a journal `pending` that matches that record is resumed or rolled back.
//
// Every write goes through safe-fs. Right before each one, the step's ownership is checked again on its folder as it
// resolves at that moment (assertPlanAllowed on that step), so a symlinked folder swapped in after the plan check is
// refused before the write into `.git`, `node_modules` or another class (best effort against a change made during the
// run: design §9.6). This file is on test/repo/hygiene.test.ts's
// WRITE_ALLOWLIST only for the recursive delete of `.izzy-ds/staging/<hex>` (removeStagingDir), after resolveInside,
// and only once no folder on that path is a symlink.
import { AsyncLocalStorage } from 'node:async_hooks';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { constants, type BigIntStats, type Stats } from 'node:fs';
import { access, chmod, lchown, lstat, readFile, readdir, realpath, rm, rmdir, stat } from 'node:fs/promises';
import { hostname, userInfo } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { adapters } from '../../adapters/index.js';
import { loadCompat, type Compat } from '../../core/compat.js';
import { CONFIG_PATH, ConfigError, parseConfig } from '../../core/config.js';
import { UnsafePathError, isRepoPath, mkdirSafe, type FolderIdentity, readBytesSafe, readTextSafe, removeFileSafe, resolveInside, sha256, toRepoPath, writeFileSafe } from '../../core/safe-fs.js';
import { canonicalJson } from '../../check/digest.js';
import { withHint } from '../../check/hints.js';
import { jsonValueProblem, prettyJson } from '../json.js';
import { EXACT_VERSION, cliCommand, gitAt, kitVersion, localCli, printedCli as printedCliOf } from '../package.js';
import { printedWord } from '../shell.js';
import {
  assertRootMayStart,
  checkUserStateFile,
  userStateDirIfAny,
  ensureUserStateDir,
  assertStateDirOutside,
  foreignOwned,
  isClaimEntry,
  mayUse,
  ownershipRefusal,
  applyLockPath,
  pendingRecordPath,
  shellWord,
  userNameOf,
  userStateDir,
  clearDeadUserStateLock,
  assertNotApplying,
  withApplyLock,
  setClaimReserving,
  type ClaimReserved,
  withUserStateLock,
  writeUserStateFile,
  type Owned,
} from '../user-dir.js';
import { blockDigest, findBlock, upsertBlock } from './blocks.js';
import { applyConfirmation, assertConfirmedPlan, assertPlanMadeHere, plansMadeHere } from './consent.js';
import { journalText, loadJournal, readJournal, saveJournal, type Journal, type JournalEdit, type JournalEntry, type JournalOnDisk, type PendingTransaction } from './journal.js';
import { MANIFEST_PATH, blockKey, loadManifest, manifestText, parseManifest, saveManifest, type ImpeccableRecord, type KitManifest } from './manifest.js';
import { impeccableRecordAfter } from '../impeccable.js';
import { assertPlanAllowed, kitPathTrusted, readAgentLinks, symlinkOnPath, unresolvedLink, type AgentLinks } from './ownership.js';
import { APPLY_CLAIM_PATH, DIGEST_PATTERN, JOURNAL_PATH, STAGING_ROOT, backupPath, fold, isProjectEditPath, isStatePath, stagingDir, stepPath, tempNameFor } from './paths.js';
import { walkRealPath } from '../../check/real-path.js';
import { digestInPlace, expectsEntry, holdsEntry, isPlaced, moved, placeIn, recordSteps, throughUnresolved, unrecordable } from './recorded.js';
import { draftedMoved, readPlan, readPlanForNote } from './plan-file.js';
import { PlatformPatchError, mergePlatformPatch } from './platform-patch.js';
import { assertInstallTarget, type ApprovedLockfile } from '../detect.js';
import { PM_COMMANDS, assertNoCommittedNodeModules, assertRunAllowed, createRunner, runPathArgs, splitOf, type CommandOutcome, type CommandRunner } from './run.js';
import { formOf, runLeftLine, unknownRunLine, type RunReached } from './run-leaves.js';
import { PLAN_DIFF_PATH, PLAN_PATH, PlanError, type ApplyStep, type Plan } from './types.js';
import { codeOf, isMissing, pathExists } from '../errno.js';

export const STAGING_DIR = STAGING_ROOT; // '.izzy-ds/staging'

export interface ApplyOptions {
  runner?: CommandRunner;
  today?: () => string; // UTC YYYY-MM-DD for JournalEntry.appliedAt; default: the UTC date now
  pkgRoot?: string; // for the kitVersion check and the default runner
  confirmedDigest: string; // the digest of the plan the CLI showed and the developer confirmed (round 9, M-6)
  consented: boolean; // the developer typed the answer, or passed --yes
  env?: NodeJS.ProcessEnv; // for the per-user records; tests set XDG_CONFIG_HOME
  note?: (s: string) => void; // round 14, row 4: what the run says besides its result (a staging folder no record claims)
  left?: (s: string) => void; // issue #139: what a finished rollback doesn't undo, one line for each command; default: `note`
  // Issue #309: called with a rollback's end once everything is done but the drop of its record; the record goes only after it
  // resolves, so it must resolve once the report is out (written, not queued), and reject when it couldn't be. A run killed
  // before that leaves the record, and the next `--rollback` reports again: at least once. The same error is still thrown, and
  // the same paths returned, after the record is gone. Without it the promise is weaker: the record goes first, and a caller
  // killed before it prints what it got has lost it for good.
  // `late` is aborted once the report's time is over (reportMs): the locks go then and the next run says it, so nothing of it
  // may be written after that. Look at it right before each write.
  report?: (end: RollbackEnd, late: AbortSignal) => Promise<void>;
  reportMs?: number; // how long `report` may take (tests); default: REPORT_MS
  // Codex re-check R2-6: the CLI's check that what the developer read (plan.diff) is this plan's, when consent did not
  // come from the prompt; called under the checkout claim right before a fresh transaction starts (no pending transaction
  // of this plan, no journal entry for it), never on a resume, whose plan was read before its apply began
  review?: (plan: Plan) => Promise<void>;
}
/** How a rollback ended: the error that says what it kept or listed, or null; and the paths it put back. */
export interface RollbackEnd {
  error: Error | null;
  restored: readonly string[];
}
// A plan with conflicts never applies (PlanError('conflicts')), so a result has none to list (PR #21 review)
export interface ApplyResult {
  status: 'applied' | 'already-applied' | 'nothing-to-apply';
  applied: number;
  ran: string[][];
  next: string[];
}
export class ApplyError extends Error {
  readonly stepIndex: number | null;
  readonly restored: string[];
  readonly ran: string[][];
  constructor(message: string, detail: { stepIndex: number | null; restored: string[]; ran: string[][] }) {
    super(message);
    this.name = 'ApplyError';
    this.stepIndex = detail.stepIndex;
    this.restored = detail.restored;
    this.ran = detail.ran;
  }
}

type Bytes = Uint8Array;
type FileStep = Exclude<ApplyStep, { kind: 'run' }>;
type RunStep = Extract<ApplyStep, { kind: 'run' }>;
// What a file step expects to find at its path (`before`) and leaves there (`after`); null = absent.
export interface Expected {
  path: string;
  before: Bytes | null;
  after: Bytes | null;
}
interface Context {
  root: string;
  realRoot: string; // its real path, resolved once for the checks each step makes
  plan: Plan;
  journal: Journal;
  links: AgentLinks; // read again after each run step, which may have made a link (Task 3 review M-4)
  compat: Compat;
  runner: CommandRunner;
  // the root's work tree top, as assertNoCommittedNodeModules found it: what the runner's executable lookup is anchored at
  // (re-check R1-11); null outside a work tree, undefined before that check ran (the root then)
  top?: string | null;
}

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const text = (b: Bytes) => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('utf8');
const bytes = (s: string): Bytes => Buffer.from(s, 'utf8');
const digestOf = (b: Bytes | null) => (b === null ? null : sha256(b));
const nothing = (): ApplyResult => ({ status: 'nothing-to-apply', applied: 0, ran: [], next: [] });
const todayUTC = () => new Date().toISOString().slice(0, 10);

async function readOrNull(root: string, p: string): Promise<Bytes | null> {
  try {
    return await readBytesSafe(root, p);
  } catch (e) {
    if (isMissing(e)) return null;
    throw e;
  }
}

// ---- the per-user record of pending transactions ------------------------------------------------------------------

// 'pending.json', in the folder ensureUserStateDir(env) returns
const recordFile = (env: NodeJS.ProcessEnv) => path.basename(pendingRecordPath(env));
const digestSchema = z.string().regex(DIGEST_PATTERN);
const keptSchema = z.strictObject({ path: z.string(), why: z.string().nullable(), copy: z.string().nullable(), note: z.string().optional(), at: z.string().optional() });
const transactionSchema = z.strictObject({
  id: digestSchema,
  startedAt: z.string(),
  backups: z.record(z.string(), z.string().nullable()), // the journal's pending.backups, as begun
  base: z.record(z.string(), digestSchema.nullable()), // each backed-up path's digest at plan time: what its copy must hold
  // the manifest's digest when the transaction began (its copy is manifestCopy(id)); null: there was none (review M-1)
  manifest: digestSchema.nullable().optional(),
  // the folders the plan's paths needed that didn't exist when it began, deepest first: a rollback removes them once
  // empty (review M-2)
  folders: z.array(z.string().refine(isRepoPath)).optional(),
  // each backed-up path's real path when it began (fold of its parent's real repo path, plus its name): a rollback puts
  // nothing back through a folder that resolves elsewhere since (round 2, I-1)
  // round 3, row 1: each path's folder as it was, never folded: its real repo path NFC-normalised ('.' for the root), and
  // its device and inode when it existed (null for a folder the apply creates)
  // round 7, row 1: and its birth time ('0' where the file system has none)
  real: z.record(z.string(), z.strictObject({ dir: z.string(), dev: z.string().nullable(), ino: z.string().nullable(), birth: z.string().optional() })).optional(),
  // round 4, row 3: for a path whose folder the apply creates, the lstat identity of every segment of its folder path as
  // it was when the transaction began (dev, ino, and whether it was a link), plus each folder the apply makes, recorded
  // as it makes it, before anything is written into it (checkFolders). A restore checks every segment against this.
  // Round 7, row 1: with each folder's birth time ('0' where the file system has none: Linux reuses a removed folder's
  // inode at once), and, for one the apply makes, whether it was renamed into its name yet (`placed`; false while it is
  // under its temp name, true once every level of its path is in place).
  segments: z.record(z.string(), z.strictObject({ dev: z.string(), ino: z.string(), link: z.boolean(), birth: z.string().optional(), placed: z.boolean().optional() })).optional(),
  // Rounds 7 and 8: for each journaled path (and the manifest), every state the apply itself left it in: its digest when
  // the transaction began, after each step of the plan, and after each run step that finished (null: absent). A rollback
  // deletes a file at a path absent at begin only when it still holds one of them (the content guard), and a rollback
  // after a stop reverts a file only when it still holds one of them; otherwise the team changed it (a conflict).
  results: z.record(z.string(), z.array(digestSchema.nullable())).optional(),
  // Codex re-check 3, S2-2 and S1-6: the states a step leaves a path in, each with that step's index: a file step's planned
  // result (written at begin) and what a run step's command left (recorded when it exited). With it, `results` holds only
  // states the apply is known to have left (the plan-time ones, the manifest it saved), and a step's state counts as the
  // apply's own only once the checkpoint shows that step begun (ownStatesOf): a planned result is never evidence of a write.
  byStep: z.record(z.string(), z.array(z.tuple([z.number().int().nonnegative(), digestSchema.nullable()]))).optional(),
  kit: z.array(z.string()).optional(), // the plan's kit-owned creates: restored only while kitPathTrusted holds
  journal: digestSchema.nullable().optional(), // the journal's digest when it began; null: there was none (round 2, M-1)
  // Round 11, row 3: set once a rollback has done its restores, before it clears the journal: every path or folder it kept,
  // with its reason and its copy. Its clean-up is under way until the record is dropped, its last step; a stop before that
  // is finished by the next --rollback, which reports this list again, and no apply starts a transaction over it.
  kept: z.array(keptSchema).optional(),
  // Round 12, row 3: set by a rollback with no journal `pending` (lost, or never saved), before its first restore.
  rollingBack: z.literal(true).optional(),
  // Round 17, rows 1 and 8: set by --adopt (or --rollback) over a transaction whose steps izzy-ds can't tie to the journal's
  // `pending`: nothing was restored, and this is what it said, the list of copies it kept. Written before the journal's
  // `pending` is ended, as a rollback's kept list is, so a stop after it is finished by the next --rollback, which says it again.
  listed: z.string().optional(),
  // Round 17, row 2: another transaction this user's record held for this repo, which the journal didn't name, when --adopt
  // took the journal's over: its staging folder, kept and never swept, reported with the rollback's kept list.
  // Issues #251 and #299: also each file that may have gone with a folder the apply had placed below a link and then had to make
  // anew (goneWith). Every rollback says each entry, and so does the listing that replaces the record (keepUntied).
  displaced: z.array(keptSchema).optional(),
  // Round 16: taken over by `izzy-ds apply --rollback --adopt` (adoptPending), from staging's copy of the steps: no folder
  // identities came with it (another machine's, or lost with the record), so its rollback writes nothing through a link
  // anywhere on a path, and removes a folder the apply created only while it is an empty folder
  adopted: z.literal(true).optional(),
  // Issue #224: for each path a link was on when the transaction began, the folder it led to ('.' for the root), exactly as the
  // disk spells it (`real` is NFC-normalised). A path that isn't here had no link on it
  places: z.record(z.string(), z.string()).optional(),
  // Round 15, row 5: each backed-up path's permission bits when it began, the manifest's too: every copy and every restore
  // gets them, whatever the umask
  modes: z.record(z.string(), z.number().int().min(0).max(0o777)).optional(),
  // Codex A2-5: written right before the journal that lists this transaction as applied, holding that entry's digest
  // (entryDigest). The journal is repo content: an entry naming this id counts as the apply's completion (its copies swept,
  // the record dropped) only while this matches it (completedIn); a journal restored or edited to list an interrupted
  // transaction as applied is a stopped apply, rolled back from its copies.
  completed: digestSchema.optional(),
  // Review 1, R01: a remove plan's, written with `completed`: the digests of the manifest (null: absent) and the journal its
  // commit leaves. The record is kept through its clean-up and dropped only once both are deleted; each delete happens
  // only while the file still holds the digest recorded here (finishRemove), so a journal that merely ends with a remove
  // entry (restored, edited, another user's) never deletes anything.
  removing: z.strictObject({ manifest: digestSchema.nullable(), journal: digestSchema }).optional(),
  // Codex re-check R2-8: written at begin by an izzy-ds that always records `completed` before the journal entry, so a
  // record with it and without `completed` never finished, whatever the journal lists. A record without it (an older
  // izzy-ds's) whose apply the journal lists may have finished or not (legacyCompletion): --rollback keeps its copies
  // and names both ways on.
  marksCompletion: z.literal(true).optional(),
  // Codex re-check 3, S2-1: the identity (folderIdOf: device, inode, birth time where kept) of the staging folder this begin
  // made, exclusively, recorded before anything is written into it. A rollback, a resume and a sweep read or remove the
  // folder at `stagingDir(id)` only while it is this one (stagingHeld); a record with neither field is from a build before.
  staging: z.string().regex(/^\d+:\d+(:\d+)?$/).optional(),
  // S2-1: written at begin by a build that records `staging` once it made the folder: with it and no `staging` yet, the record
  // was stopped before that, and holds only an empty folder at its name
  reservesStaging: z.literal(true).optional(),
  // Codex re-check 4, T2-2 and T1-2: the plan's run steps' indices. A run step's `byStep` states are recorded here once its
  // command exited, so they are evidence of what it did; a file step's (and the commit's) are planned at begin, and count
  // only with the checkpoint's evidence that the apply wrote them (evidenceOf). A record without it is from a build before.
  runs: z.array(z.number().int().nonnegative()).optional(),
  // Codex re-check R4-7: the plan's read-only inputs (in `base`, no step's path: sync's config with the pin it fetched
  // from), which a rollback never writes back (restore), so a team edit to one made while the plan applied stays theirs
  reads: z.array(z.string()).optional(),
  // Codex IMP-1: what the impeccable install step left on disk, read right after it succeeded and recorded before its
  // checkpoint (the journal marking it done), so a resume that skips it records that, never what is on disk by then
  impeccable: z
    .strictObject({
      installer: z.string().max(64).regex(EXACT_VERSION),
      bundles: z.strictObject({ 'claude-code': z.string().max(64).regex(EXACT_VERSION).optional(), codex: z.string().max(64).regex(EXACT_VERSION).optional(), cursor: z.string().max(64).regex(EXACT_VERSION).optional() }),
    })
    .optional(),
});
type PendingRecord = z.infer<typeof transactionSchema>;
// The digest a record's `completed` holds for a journal entry, and whether `journal` lists `record`'s transaction as the
// applied one it finished (Codex A2-5).
// The plan's read-only inputs (Codex A4-8, re-check R4-7): its `base` paths no step changes, in base's order.
// Codex re-check round 2 ruling (workspaces): the lockfile a plan's package-manager step rewrites is in `base`, checked
// before the apply begins (baseOnDisk), and is the install's to change, so it is no read-only input
const LOCKFILE_NAMES = new Set(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock']);
// a `record` step writes nothing at its path (issue #207), so that is an input too: its bytes are checked again before the
// manifest records them, and a rollback never writes there (resultStates: it counts for no run step's change either)
const readsOf = (plan: Plan): string[] => {
  const touched = new Set(plan.steps.flatMap((st) => (st.kind === 'record' || stepPath(st) === null ? [] : [stepPath(st)!])));
  const installs = plan.packageManager !== null && plan.steps.some((st) => st.kind === 'run' && st.command[0] === PM_COMMANDS[plan.packageManager!].install[0]);
  const lockfile = installs ? lockfileOf(plan) : undefined;
  return Object.keys(plan.base).filter((p) => !touched.has(p) && p !== lockfile);
};
// The one lockfile `plan`'s install may rewrite, by its exact path: the `base` path no step names whose name is a lockfile's.
// Undefined when there is none or more than one, and then no install runs (approvedLockfile).
const lockfileOf = (plan: Plan): string | undefined => {
  const named = new Set(plan.steps.flatMap((st) => (stepPath(st) === null ? [] : [stepPath(st)!])));
  const found = Object.keys(plan.base).filter((p) => LOCKFILE_NAMES.has(path.posix.basename(p)) && !named.has(p));
  return found.length === 1 ? found[0] : undefined;
};
const entryDigest = (e: JournalEntry): string => sha256(canonicalJson(e));
const completedIn = (record: PendingRecord, journal: Journal): boolean => {
  const e = journal.entries.find((x) => x.id === record.id);
  // issue #234: a remove past its commit (`removing`) is applied while the journal has an entry of its id, whatever a merge
  // made of the rest of it: undoing it would contradict that entry (removalJournalMoved then says the journal changed)
  return e !== undefined && (record.removing !== undefined || record.completed === entryDigest(e));
};
const legacyCompletion = (record: PendingRecord, journal: Journal): boolean =>
  record.marksCompletion !== true && record.completed === undefined && journal.entries.some((x) => x.id === record.id);
// Whether `record` alone proves that its apply never reached its commit: `completed` is saved right before the journal is.
const neverCommitted = (record: PendingRecord): boolean => record.marksCompletion === true && record.completed === undefined;
const completionUnknown = (id: string) =>
  new PlanError(
    'pending',
    `${JOURNAL_PATH} lists the apply ${id} as applied, but its per-user record, from an older izzy-ds, can't show that the apply finished, and ` +
      `${stagingDir(id)} still holds the copies from before it, so izzy-ds changed nothing: if that apply finished, move ${stagingDir(id)} out of the repo, ` +
      `then run ${cli()} apply --rollback, which clears its record; to undo it instead, delete the entry ${id} from ${JOURNAL_PATH}, then run ${cli()} apply --rollback, ` +
      'which restores the copies',
  );
const recordsSchema = z.strictObject({ version: z.literal(1), transactions: z.record(z.string(), transactionSchema) });

// Every repo's pending transaction on this machine, keyed by the repo's real path. The file must pass
// checkUserStateFile; one that isn't a record izzy-ds wrote vouches for nothing and is PlanError('user-dir').
async function readRecords(dir: string, env: NodeJS.ProcessEnv): Promise<Map<string, PendingRecord>> {
  const file = pendingRecordPath(env);
  if ((await checkUserStateFile(file, undefined, undefined, env)) === 'absent') return new Map();
  let raw: string;
  try {
    raw = await readTextSafe(dir, recordFile(env));
  } catch (e) {
    if (isMissing(e)) return new Map(); // removed since the check
    throw e;
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    json = undefined;
  }
  const parsed = jsonValueProblem(json) === null ? recordsSchema.safeParse(json) : null;
  if (!parsed?.success) throw new PlanError('user-dir', `${file} is not a record izzy-ds wrote; delete it and re-run`);
  return new Map(Object.entries(parsed.data.transactions));
}

// Read-modify-write of the record file under its lock (concurrent applies in other repos keep their entries).
async function updateRecords(root: string, env: NodeJS.ProcessEnv, change: (all: Map<string, PendingRecord>, realRoot: string) => void): Promise<void> {
  const dir = await ensureUserStateDir(env);
  const realRoot = await realpath(root);
  const name = recordFile(env);
  await withUserStateLock(dir, name, async (lockDir) => {
    const all = await readRecords(dir, env);
    change(all, realRoot);
    if (all.size === 0) await removeFileSafe(dir, name);
    // 0600 under any umask, staged in the lock folder and renamed into place (round 2, M-1)
    else await writeUserStateFile(name, prettyJson({ version: 1, transactions: Object.fromEntries(all) }), env, undefined, lockDir);
  });
}

// Rounds 15 and 16, row 3: the journal's pending transaction looked like this run's, but its record no longer holds it:
// `lost`, with both ways out, finish it where it began or --adopt (round 16: never steps by hand). A journal that records
// no starter (from before round 13, or not izzy-ds's) says it wasn't started here.
function recordLost(pending: PendingTransaction): PlanError {
  const ways = `${ELSEWHERE}; ${adoptWayPlain()}`;
  if (pending.uid === undefined) {
    return new PlanError(
      'pending',
      `${JOURNAL_PATH} records an apply in progress (${pending.id}) that wasn't started on this machine; izzy-ds resumes or rolls back only its own transactions, ` +
        `so nothing was changed: ${ways}`,
    );
  }
  return new PlanError('pending', `${headOf({ journal: true }, pending.id, ownerFromPending(pending), NO_LONGER)}${ways}`);
}

// The per-user record of the journal's pending transaction, or PlanError('pending') when this machine never started it.
// Round 17, row 8: a journal whose backups aren't the recorded ones names --rollback, which lists each copy, keeps the folder
// and ends the pending transaction (keepUntied), as for a transaction with no steps izzy-ds can trust; never steps by hand.
async function recordOf(root: string, pending: PendingTransaction, env: NodeJS.ProcessEnv): Promise<PendingRecord> {
  const record = await recordMatching(root, pending, env);
  if (record === 'mismatch') throw new PlanError('tampered', `${JOURNAL_PATH}: ${BACKUPS_DIFFER}; run ${cli()} apply --rollback`);
  // Codex re-check 4, T1-6, T2-5, T3-8, T4-4: the one reconciled record (staging's copy of the steps one write ahead counts
  // too, stepsResults), which the resume check, every launch's approved lockfile and the rollback all receive
  return stepsResults(root, record);
}
const BACKUPS_DIFFER = "the pending transaction's backups aren't the ones izzy-ds recorded when it began";
// The same, with `mismatch` for a record whose backups aren't the journal's (the caller lists and keeps the copies).
async function recordMatching(root: string, pending: PendingTransaction, env: NodeJS.ProcessEnv): Promise<PendingRecord | 'mismatch'> {
  const dir = await ensureUserStateDir(env);
  const record = (await readRecords(dir, env)).get(await realpath(root));
  if (record === undefined || !isOwnPending(pending, record)) throw recordLost(pending);
  return prettyJson(record.backups) === prettyJson(pending.backups) ? record : 'mismatch';
}

// Two identities name the same folder: the same device, inode and link-ness. Birth time is never compared here (round 8,
// row 1): APFS moves it back with an older mtime (touch, rsync -a, cp -p, tar -x) and overlayfs changes it on copy-up, so
// on a folder that was there when the apply began, or one the apply has placed, it would refuse the team's own folder.
// It only proves a folder the apply made but hadn't marked placed (recordedMatch), and the content guard keeps the files.
// Known limit (round 10, row 2): a folder that was there when the apply began, removed and made again at the same path,
// can take its old inode on a file system that reuses inodes (Linux), and is then taken for the original: a resume puts
// the planned files in it, and a rollback restores a deleted kit file there. No team file is changed or removed. A later
// birth time can't tell it apart, as it does for a placed folder: overlayfs copies a lower-layer folder up, with a new
// birth time, as soon as a plain apply makes a folder in it.
const known = (birth: string | undefined): birth is string => birth !== undefined && birth !== '0';
const sameId = (was: SegmentId, now: SegmentId): boolean => was.dev === now.dev && was.ino === now.ino && was.link === now.link;
// A folder the apply placed (round 9, row 1): its identity, and a birth time no later than the recorded one. Linux gives a
// folder made after the placed one is removed that one's inode, with a later birth time; APFS only ever moves a birth
// time back (an older mtime), and overlayfs never copies up a folder the apply made in its upper layer. Known limit: on a
// file system with no birth time (ext4 with 128-byte inodes), a team folder that took a placed folder's inode can't be
// told apart from it, and a resume writes the plan's files into it.
const samePlaced = (was: SegmentId, now: SegmentId): boolean =>
  sameId(was, now) && !(known(was.birth) && known(now.birth) && BigInt(now.birth) > BigInt(was.birth));
// Two repo paths a case-folding or normalising disk opens as one: the same number of segments, each pair equal after
// `fold` (NFC, ignorables dropped, full case fold) (round 7, row 2).
const foldsTo = (a: string, b: string): boolean => a.split('/').length === b.split('/').length && fold(a) === fold(b);

// How a folder on disk (`now`, its lstat identity) stands against the per-user record (rounds 6 to 8):
// - 'same': it is the folder recorded for `rel`, or, on a disk that opens one folder under several spellings (APFS and
//   NTFS fold case, HFS+ normalises), the folder recorded under another spelling of the same path (`foldsTo`) with the
//   same identity, never a link (round 7, row 2: identity alone doesn't make two paths one).
// - 'proven': `rel`'s record is of a folder the apply made but hadn't marked placed yet, and the folder there is that one
//   by its identity and its birth time (round 7, row 1(c)); the caller marks it placed (round 8, row 4).
// - 'unproven': the same, but the file system keeps no birth time (round 8, row 3): it is the apply's own only while it is
//   empty (the bound of mkdirSafe's documented limit); one holding anything is left alone.
// - 'other': `rel`'s record names another folder (a swap, or a link put in its place), or, for a folder the apply placed,
//   one with a later birth time (round 9, row 1).
// - 'unplaced': `rel`'s record is of a folder the apply made but hadn't marked placed, and the folder there is another one
//   (another identity, or the same inode with another birth time: Linux reuses a removed folder's inode).
// - 'unrecorded': nothing is recorded for it.
function recordedMatch(record: PendingRecord, rel: string, now: SegmentId): 'same' | 'proven' | 'unproven' | 'other' | 'unplaced' | 'unrecorded' {
  const segments = record.segments ?? {};
  if (Object.hasOwn(segments, rel)) {
    const was = segments[rel]!;
    if (was.placed === false) {
      if (!sameId(was, now)) return 'unplaced';
      if (known(was.birth) && known(now.birth)) return was.birth === now.birth ? 'proven' : 'unplaced';
      return 'unproven';
    }
    if (was.placed === true) return samePlaced(was, now) ? 'same' : 'other';
    return sameId(was, now) ? 'same' : 'other';
  }
  if (!now.link) {
    for (const [other, was] of Object.entries(segments)) {
      if (other !== rel && foldsTo(other, rel) && !was.link && was.placed !== false && (was.placed === true ? samePlaced(was, now) : sameId(was, now))) return 'same';
    }
  }
  return 'unrecorded';
}
const idOf = (st: { dev: bigint; ino: bigint; birthtimeNs: bigint; isSymbolicLink(): boolean }): SegmentId => ({
  dev: String(st.dev),
  ino: String(st.ino),
  link: st.isSymbolicLink(),
  birth: String(st.birthtimeNs),
});
// A folder the plan needed that wasn't there when the apply began (`folders`).
const madeByPlan = (record: PendingRecord, rel: string): boolean => record.folders?.includes(rel) === true;
// The folder `up` levels above `dir` ('.' for the root).
const levelIn = (dir: string, up: number): string => dir.split('/').slice(0, up === 0 ? undefined : -up).join('/') || '.';
// Why a recorded folder that is now another one gets nothing (the restore's reason, round 4 row 3).
const notTheOne = (record: PendingRecord, rel: string) => `its folder ${rel} isn't the one ${madeByPlan(record, rel) ? 'the apply created' : 'that was there when the apply began'}`;
const notPlaced = (rel: string) => `its folder ${rel} isn't one izzy-ds placed there`;
const UNRECORDED = "wasn't there when the apply began, and izzy-ds has no record of making it";

export { tempNameFor }; // paths.ts's, for the tests that plant a killed run's debris

// Saves, in the per-user record (written in full and synced, then renamed into place: writeUserStateFile), the identity of
// each folder in `made`: one just made under its temp name (placed false, from mkdirSafe's placing), or every level now
// renamed into place (placed true). `gone`: what is lost with the identities it replaces (goneWith), in the same save.
async function recordFolders(root: string, record: PendingRecord, env: NodeJS.ProcessEnv, made: Record<string, SegmentId>, gone: readonly Kept[] = []): Promise<PendingRecord> {
  const next: PendingRecord = { ...record, segments: { ...(record.segments ?? {}), ...made }, ...(gone.length === 0 ? {} : { displaced: [...(record.displaced ?? []), ...gone] }) };
  await updateRecords(root, env, (all, realRoot) => {
    if (all.get(realRoot)?.id === record.id) all.set(realRoot, next);
  });
  return next;
}

// Issues #251 and #299: what the record forgets when the apply makes `rel`, the folder at `place`, anew: it had placed one there,
// so the files it may have written below it (`written`, asked only then: it goes through the whole plan) may have gone with that
// one. Asked before the old identities are replaced, and saved with the new one. Only a file below a link (as absentBelow) whose
// every folder was placed: without that it was never written. One entry for a file, however often its folder is made and by
// whichever spelling of the link.
const WENT = 'a copy the apply wrote may have gone with the folder that was at '; // how keptLine knows such an entry
const FIND_IT = '. To undo it, find that folder and delete '; // what is left to do: said by --rollback, as every other remedy
function goneWith(record: PendingRecord, written: () => readonly string[], rel: string, place: string): Kept[] {
  if (recordOfFolder(record, rel)?.placed !== true) return [];
  const gone: Kept[] = [];
  for (const p of written()) {
    const at = linkedPlace(record, p);
    if (at?.startsWith(`${place}/`) !== true) continue;
    const folders = p.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/')).filter((dir) => madeByPlan(record, dir));
    if (!folders.every((dir) => recordOfFolder(record, dir)?.placed === true)) continue;
    if ([...(record.displaced ?? []), ...gone].some((d) => sameFile(record, d.path, p))) continue;
    gone.push({ path: p, why: `${WENT}${place} earlier in the apply; izzy-ds doesn't know where that folder is now${FIND_IT}${at.slice(place.length + 1)} in it, if the apply created it`, copy: null });
  }
  return gone;
}
// Whether two paths of the plan are one file: one path, or two spellings of it (`foldsTo`) with the same recorded place, as
// onePlace says of folders. Two names in one folder that differ in case are two places, and two files where the disk says so.
const sameFile = (record: PendingRecord, a: string, b: string): boolean => a === b || (foldsTo(a, b) && linkedPlace(record, a) !== undefined && linkedPlace(record, a) === linkedPlace(record, b));

// Checks each folder level `p` needs against the per-user record before a step writes (`make`) or deletes `p` (round 6,
// row 1), and, for a write, makes each missing level the plan needed, one at a time: mkdirSafe makes it under its derived
// temp name, the record saves its identity as not yet placed, it is renamed into place, and right after that one more
// record write marks it placed (round 8, row 3(a): each level on its own, so a stop leaves at most one level unmarked).
// - A recorded folder (a begin-time segment, or one the apply made) that is now another folder, or a link put in its
//   place, refuses the step: `its folder <rel> isn't the one …; izzy-ds writes nothing into it` (`deletes nothing in it`
//   for a delete). One the apply made but hadn't marked placed that is another folder refuses as one izzy-ds never placed.
// - One the apply made but hadn't marked placed, proven by its birth time, or, with no birth time, still empty, is the
//   apply's: a resume marks it placed (round 8, rows 3 and 4).
// - A folder that was there when the apply began and is gone now refuses the step (`its folder <rel> is gone`): it is never
//   made again (round 7, row 7).
// - A folder the plan needed that has no record ('unrecorded') isn't the apply's: none of its own stands at its name
//   unrecorded. Nothing is written into it, empty or not, or through it when it is a link.
// - `p`'s own folder, when it was there when the apply began, must still be the one recorded then (`real`: dev, ino and
//   the spelled real path; never its birth time, round 8, row 1).
// - A folder the plan needed is looked at and made in `at`, `p`'s place (issue #224): it is below any link, so a link moved
//   meanwhile gets nothing made in the folder it leads to now. The record keeps it by its spelled path.
// - `written`: the files the apply may have written before this step (goneWith).
async function checkFolders(root: string, record: PendingRecord, env: NodeJS.ProcessEnv, p: string, at: string, make: boolean, written: () => readonly string[] = () => []): Promise<PendingRecord> {
  const realRoot = await resolveInside(root, '.');
  const segments = p.split('/').slice(0, -1);
  const nothing = make ? 'izzy-ds writes nothing into it' : 'izzy-ds deletes nothing in it';
  const markPlaced = async (rel: string) => {
    record = await recordFolders(root, record, env, { [rel]: { ...(record.segments ?? {})[rel]!, placed: true } });
  };
  for (let i = 1; i <= segments.length; i++) {
    const rel = segments.slice(0, i).join('/');
    const place = madeByPlan(record, rel) ? levelIn(at.split('/').slice(0, -1).join('/'), segments.length - i) : rel;
    const abs = path.join(realRoot, ...place.split('/'));
    const st = await lstat(abs, { bigint: true }).catch((e: unknown) => {
      if (isMissing(e)) return null;
      throw e;
    });
    if (st === null) {
      if (!madeByPlan(record, rel)) throw new Error(`its folder ${rel} is gone; ${nothing}`);
      if (!make) return record; // nothing below it to delete
      await mkdirSafe(root, place, {
        temp: tempNameFor(record.id, 'dir', rel),
        placing: async (made) => {
          const id: SegmentId = { dev: String(made.dev), ino: String(made.ino), link: false, birth: String(made.birth), placed: false };
          record = await recordFolders(root, record, env, { [rel]: id }, goneWith(record, written, rel, place));
        },
      });
      await markPlaced(rel);
      await ownLikeFolder(root, place);
      continue;
    }
    const match = recordedMatch(record, rel, idOf(st));
    if (match === 'same') continue;
    if (match === 'proven') {
      await markPlaced(rel);
      continue;
    }
    if (match === 'unproven') {
      if (st.isDirectory() && (await readdir(abs)).length === 0) {
        await markPlaced(rel);
        continue;
      }
      throw new Error(`${notPlaced(rel)}; ${nothing}`);
    }
    if (match === 'other') throw new Error(`${notTheOne(record, rel)}; ${nothing}`);
    if (match === 'unplaced') throw new Error(`${notPlaced(rel)}; ${nothing}`);
    if (!madeByPlan(record, rel)) continue; // no record of it: a folder that was there when the apply began
    if (st.isSymbolicLink()) throw new Error(`${rel} ${UNRECORDED}; it is a link, so ${make ? 'izzy-ds writes nothing through it' : 'izzy-ds deletes nothing through it'}`);
    if (!st.isDirectory() || (await readdir(abs)).length > 0) throw new Error(`${rel} ${UNRECORDED}; it holds files izzy-ds never wrote, so ${nothing}`);
    throw new Error(`${rel} ${UNRECORDED}, so ${nothing}`);
  }
  const began = record.real !== undefined && Object.hasOwn(record.real, p) ? record.real[p] : undefined;
  if (began !== undefined && began.dev !== null) {
    const place = await placeOf(root, p);
    if (place.dir !== began.dir || place.dev !== began.dev || place.ino !== began.ino) {
      throw new Error(`its folder ${segments.length === 0 ? '.' : segments.join('/')} isn't the one that was there when the apply began; ${nothing}`);
    }
  }
  return record;
}

// After a rollback's restores and debris sweep, each folder the plan needed that is still there and isn't provably the
// apply's own, with the reason: a recorded folder that is now another one, one izzy-ds made but never placed, and one
// with no record (the debris sweep removes none of them). Each is the team's: it stays as it is, and is listed (round 6,
// row 3); after a stop it is kept, and the rollback finishes (round 10, row 1). A folder that is the apply's own and holds
// the team's files stays, silently.
//
// Below a link (issues #224 and #232) each folder is looked at in its place, never where the link leads now, and what is the
// apply's own is listed too when it stays for another reason than the team's files: a temporary file or folder that couldn't
// be removed, and a folder that couldn't be, that can't be read, that holds something listed here or a file `kept` lists
// (by what is there, never by the path alone), or that a link on its place keeps izzy-ds from looking at.
//
// With no link (issue #245) the same is listed, in the same words, but a folder of the apply's own is not listed for holding a
// folder or a file that isn't the apply's: that one has its own line.
async function foldersLeft(root: string, record: PendingRecord, kept: readonly Kept[]): Promise<{ path: string; why: string; at?: string }[]> {
  const realRoot = await resolveInside(root, '.');
  const out: { path: string; why: string; at?: string }[] = [];
  const places = folderPlaces(record);
  // what is at `rel`, no link on the way to it: null when nothing is, or a link is on the way; `unread`: why it can't be seen
  const look = async (rel: string): Promise<{ st: BigIntStats } | { unread: string } | null> => {
    const segments = rel.split('/');
    for (let i = 1; ; i++) {
      const at = await lstat(path.join(realRoot, ...segments.slice(0, i)), { bigint: true }).then((st) => ({ st }), (e: unknown) => (isMissing(e) ? null : { unread: codeOf(e) ?? messageOf(e) }));
      if (at === null || 'unread' in at || i === segments.length) return at;
      if (!at.st.isDirectory()) return null; // lstat: a link is none
    }
  };
  // a link on the way to `rel`, or at `rel` itself: what is there now is not in that place
  const behindLink = async (rel: string) => (await symlinkOnPath(root, rel).catch(() => false)) || (await lstat(path.join(realRoot, ...rel.split('/'))).catch(() => null))?.isSymbolicLink() === true;
  const named: string[] = []; // the listed things that are there: a folder of the apply's that holds one is listed too
  const list = (rel: string, place: string | undefined, why: string, at?: string) => {
    out.push({ path: rel, why, ...(at === undefined ? {} : { at }) });
    if (place !== undefined) named.push(place);
  };
  for (const k of kept) if (k.at !== undefined && (await look(k.at)) !== null) named.push(k.at);
  const paths = [...new Set([...Object.keys(record.places ?? {}), ...Object.keys(record.backups)])];
  const writes = paths.filter((p) => mayWrite(record, p));
  const madeFor = (rel: string) => writes.some((p) => p.startsWith(`${rel}/`)); // a folder only a read-only input needs is never made
  // and a file this rollback couldn't put back: an earlier one may have been stopped while it did, with no record of the change (a
  // command's results that couldn't be saved). One that wasn't there before the apply is only ever deleted
  for (const p of paths.filter((rel) => writes.includes(rel) || (record.base[rel] !== null && kept.some((k) => k.path === rel)))) {
    const temp = tempFileAt(record, p);
    const now = await look(temp);
    if (now !== null && 'unread' in now) list(temp, temp, `a temporary file of the apply may be there, and izzy-ds can't look (${now.unread}); delete it if it is`);
    else if (now?.st.isFile()) list(temp, temp, "it is a temporary file of the apply, and it couldn't be removed; delete it");
  }
  for (const rel of [...new Set([...places.keys(), ...(record.folders ?? [])])].filter(madeFor)) {
    const temp = within(parentOf(places.get(rel) ?? rel), tempNameFor(record.id, 'dir', rel));
    const now = await look(temp);
    // one marked placed has its own name, so nothing is left under the temporary one
    const placed = record.segments !== undefined && Object.hasOwn(record.segments, rel) && record.segments[rel]!.placed === true;
    if (now !== null && 'unread' in now) {
      if (!placed) list(temp, temp, `a temporary folder of the apply may be there, and izzy-ds can't look (${now.unread}); look into it once you can, and delete it once it is empty`);
    } else if (now?.st.isDirectory()) list(temp, temp, "it is a temporary folder of the apply, and it couldn't be removed; delete it once it is empty");
  }
  for (const rel of record.folders ?? []) {
    const place = places.get(rel);
    const spot = place ?? rel;
    const own = record.segments !== undefined && Object.hasOwn(record.segments, rel) ? record.segments[rel] : undefined;
    // what is known of one izzy-ds can't look at: one recorded and not marked placed was made under its temporary name, and
    // may never have got its own; an adopted record has none. null: the apply never made it, so nothing is said of it
    const known =
      own?.placed === true
        ? `the apply made it in ${spot}`
        : own !== undefined
          ? `the apply was putting it in ${spot} when it stopped, and its temporary name was ${tempNameFor(record.id, 'dir', rel)}`
          : record.adopted === true && madeFor(rel)
            ? `the plan needed it in ${spot}, and izzy-ds has no record of making it`
            : null;
    if (place !== undefined && known !== null && (await behindLink(place))) {
      list(rel, undefined, `${known}; a link is on that path now, so izzy-ds didn't look there: check where the folder went before you delete anything`);
      continue;
    }
    const abs = path.join(realRoot, ...spot.split('/'));
    const plain = await look(spot);
    const now = plain ?? (place === undefined ? await lstat(abs, { bigint: true }).then((st) => ({ st }), () => null) : null);
    if (now === null) continue;
    if ('unread' in now) {
      // its identity was never compared, so it isn't said to be the apply's
      if (known !== null) list(rel, spot, `${known}; izzy-ds can't look there (${now.unread}), so it doesn't know whether what is there is the folder the apply made: check that before you delete anything`);
      continue;
    }
    const { st } = now;
    const match = recordedMatch(record, rel, idOf(st));
    const entriesOf = async () => (st.isDirectory() ? readdir(abs).catch((e: unknown) => codeOf(e) ?? messageOf(e)) : []); // or why it can't be read
    if (match === 'same' || match === 'proven') {
      if (plain === null) continue; // seen through a link that is on its path now
      const entries = await entriesOf();
      if (typeof entries === 'string') list(rel, spot, `the apply made it in ${spot}, and it can't be read (${entries}); look into it, and delete it if it is empty`);
      else if (entries.length === 0) list(rel, spot, `the apply made it in ${spot}, and it couldn't be removed; delete it`);
      else if (named.some((n) => n.startsWith(`${spot}/`))) list(rel, spot, `the apply made it in ${spot}, and it isn't empty; delete it once it is`);
      continue;
    }
    // once the link leads elsewhere the path names another folder, so the line says where this one is; one that isn't the
    // apply's there is nothing of the apply's to undo
    const moved = place !== undefined && (await placeAt(root, `${rel}/x`).catch(() => null))?.at !== inDir(place, 'x');
    if (moved && match !== 'unproven' && record.adopted !== true) continue;
    const where = moved ? place : undefined;
    if (match === 'other') list(rel, place, "it isn't the folder the apply created", where);
    // 'unproven' still there after the debris sweep holds something (an empty one is removed): izzy-ds can't tell it is its own
    else if (match === 'unplaced' || match === 'unproven') list(rel, place, 'izzy-ds never placed it there', where);
    else if (st.isSymbolicLink()) list(rel, place, `it ${UNRECORDED}; it is a link`, where);
    else {
      const entries = await entriesOf();
      const held = typeof entries === 'string' ? `it can't be read (${entries})` : !st.isDirectory() || entries.length > 0 ? 'it holds files izzy-ds never wrote' : null;
      list(rel, place, held === null ? `it ${UNRECORDED}` : `it ${UNRECORDED}; ${held}`, where);
    }
  }
  return out;
}

// This repo's per-user transaction record, whatever the journal says, or null.
async function ownRecord(root: string, env: NodeJS.ProcessEnv): Promise<PendingRecord | null> {
  const dir = await ensureUserStateDir(env);
  return (await readRecords(dir, env)).get(await realpath(root)) ?? null;
}

// The same, read only, for a run that holds the apply lock (the lock is in the per-user folder, so the folder is there and
// was checked when the lock was taken): no mkdir, so a check adds no disk-changing call (round 11, row 3).
async function recordNow(root: string, env: NodeJS.ProcessEnv): Promise<PendingRecord | null> {
  return (await readRecords(userStateDir(env), env)).get(await realpath(root)) ?? null;
}

// ---- who began a transaction, and who may finish it (rounds 13 to 16) -----------------------------------------------

// The uid that began a transaction and the real path of the per-user folder holding its record (round 13, row 1(a)), written
// at begin into the journal's `pending` and into the staging folder's owner.json, so each survives the loss of the other.
// Round 14, row 3: with its user name (absent when the uid has no passwd entry; round 15, row 6: never used for a way out)
// and its gid, for setpriv. Round 15, row 3: with the folder's identity when it began (`stateId`: `<dev>:<ino>`, and round
// 16, row 4, `:<birth time>` where the file system keeps one). `stateDir` is undefined only for a journal from round 12,
// which recorded the uid alone.
interface Owner {
  uid: number;
  stateDir: string | undefined;
  stateId?: string | undefined;
  user?: string | undefined;
  gid?: number | undefined;
}
// The run deciding: its uid, the real path of its per-user folder and that folder's identity (null: none can be located, or
// it isn't there yet), or null off POSIX.
interface Me {
  uid: number;
  stateDir: string | null;
  stateId: string | null;
}
// owner.json: a state path under the staging folder, so it can never be a backup key (as kept.txt). Round 15's `backups`,
// `folders` and `manifest` (for the steps by hand, which round 16 removed) are still read from an older one, and ignored.
const ownerFile = (id: string) => backupPath(id, '.izzy-ds/owner.json');
const repoPathSchema = z.string().refine((p) => isProjectEditPath(p) && !isStatePath(p));
const STATE_ID = /^\d+:\d+(:\d+)?$/;
const ownerSchema = z.strictObject({
  version: z.literal(1),
  id: digestSchema,
  uid: z.number().int().nonnegative(),
  stateDir: z.string(),
  stateId: z.string().regex(STATE_ID).optional(),
  user: z.string().optional(),
  gid: z.number().int().nonnegative().optional(),
  backups: z.record(repoPathSchema, z.string().nullable()).optional(),
  folders: z.array(repoPathSchema).optional(),
  manifest: z.boolean().optional(),
});
const ownerJson = (id: string, o: Owner & { stateDir: string }) =>
  prettyJson({
    version: 1,
    id,
    uid: o.uid,
    stateDir: o.stateDir,
    ...(o.stateId === undefined ? {} : { stateId: o.stateId }),
    ...(o.user === undefined ? {} : { user: o.user }),
    ...(o.gid === undefined ? {} : { gid: o.gid }),
  });
const ownerFromPending = (p: PendingTransaction): Owner => ({ uid: p.uid!, stateDir: p.stateDir, stateId: p.stateId, user: p.user, gid: p.gid });

// A per-user folder as a transaction records it: its parent's real path, then its own name, never resolved (a link there is
// the folder checks' to refuse, by its own name).
async function stateDirOf(env: NodeJS.ProcessEnv): Promise<string | null> {
  let dir: string;
  try {
    dir = userStateDir(env);
  } catch {
    return null;
  }
  return path.join(await realpath(path.dirname(dir)).catch(() => path.resolve(path.dirname(dir))), path.basename(dir));
}
// A folder's identity, as the journal and owner.json record it: its device and inode, through links (stat), and round 16,
// row 4: its birth time where the file system keeps one (APFS; ext4 with large inodes, through statx), since Linux hands a
// removed folder's inode to the next one made. Two identities are the same folder when device and inode match and, where
// both have a birth time, it matches too. Without one (ext4 with 128-byte inodes) a folder made again that took the old
// one's inode can't be told apart: limit 5's case, which rows 1 and 3 keep from losing anything (the record check, --adopt).
const folderIdOf = (st: { dev: bigint; ino: bigint; birthtimeNs: bigint }) => (st.birthtimeNs > 0n ? `${st.dev}:${st.ino}:${st.birthtimeNs}` : `${st.dev}:${st.ino}`);
const sameFolderId = (a: string, b: string | undefined): boolean => {
  if (b === undefined) return true; // a journal from before round 15 recorded no identity
  const [da, ia, ba] = a.split(':');
  const [db, ib, bb] = b.split(':');
  return da === db && ia === ib && (ba === undefined || bb === undefined || ba === bb);
};
async function whoAmI(env: NodeJS.ProcessEnv): Promise<Me | null> {
  const uid = process.platform === 'win32' ? undefined : process.getuid?.();
  if (uid === undefined) return null;
  let stateId: string | null = null;
  try {
    stateId = folderIdOf(await stat(userStateDir(env), { bigint: true }));
  } catch {
    // none can be located, or it isn't there yet
  }
  return { uid, stateDir: await stateDirOf(env), stateId };
}
// Round 14, row 3: the starting run's user name, recorded at begin; undefined when its uid has no passwd entry.
const myName = (): string | undefined => {
  try {
    return userInfo().username;
  } catch {
    return undefined;
  }
};

/**
 * Rounds 15 and 16, row 3: the one decision of whose a transaction is, which every gate, refusal and sweep asks. This run's
 * own record is asked first (`ownHolds`: it holds the digest, read through mayUse): then it is `me`, whatever the journal's
 * `pending` or owner.json say. Otherwise, from the uid that began it and the folder it recorded (at its path, through links;
 * the same folder only while it is a folder with the recorded identity):
 * - this uid: `other` (reachable) when the recorded folder is another per-user folder of this uid's, which mayUse lets it
 *   use and whose record holds the digest; `unreadable` when mayUse lets it use that folder but it, or a folder above it,
 *   can't be entered (row 6: the chmod is then this uid's own); otherwise `lost`: the folder is gone, is one mayUse refuses
 *   this uid (row 3: so no way out ever names it, and a folder in another uid's HOME gets no chmod), isn't the recorded one,
 *   or its record no longer holds the transaction;
 * - another uid: `other`, reachable when the recorded folder is there (or can't be looked at, as another uid's often can't)
 *   and mayUse would let that uid use it; unreachable when it is gone, isn't the recorded one, or is refused.
 * `lost` and an unreachable `other` are finished by `izzy-ds apply --rollback --adopt` (adoptPending).
 */
type Decision =
  | { kind: 'me' }
  | { kind: 'lost'; why: string }
  | { kind: 'unreadable'; folder: string }
  | { kind: 'other'; reachable: boolean; why: string; unread?: true };
async function ownerOf(root: string, owner: Owner, me: Me, id: string, ownHolds: boolean, env: NodeJS.ProcessEnv, ownError?: Error): Promise<Decision> {
  if (ownHolds) return { kind: 'me' };
  if (owner.stateDir === undefined) return owner.uid === me.uid ? { kind: 'lost', why: '' } : { kind: 'other', reachable: true, why: '' };
  const dir = owner.stateDir;
  const now = await stat(dir, { bigint: true }).then(
    (st) => st,
    (e: unknown) => (isMissing(e) ? ('missing' as const) : ('denied' as const)),
  );
  const isRecorded = typeof now !== 'string' && now.isDirectory() && sameFolderId(folderIdOf(now), owner.stateId);
  const gone = now === 'missing' || (typeof now !== 'string' && !isRecorded);
  const goneWhy = now === 'missing' ? MISSING : ANOTHER;
  if (owner.uid !== me.uid) {
    if (gone) return { kind: 'other', reachable: false, why: goneWhy };
    // round 17, row 3: a folder this run can't look into is never answered as reachable: whether its record still holds the
    // transaction can't be told from here, so the refusal names both ways out, the run as its owner and --adopt as the uid
    // that can take it over (`unread`)
    if (now === 'denied') return { kind: 'other', reachable: false, unread: true, why: `, which uid ${me.uid} can't read` };
    const refused = await refusedFor(dir, owner.uid);
    return refused === null ? { kind: 'other', reachable: true, why: '' } : { kind: 'other', reachable: false, why: mayNotUse(owner.uid, refused) };
  }
  if (now === 'missing') return { kind: 'lost', why: MISSING };
  // row 3: a folder mayUse refuses this uid is never named, nor one in another uid's folder for a chmod (row 6)
  const refused = await refusedFor(dir, me.uid);
  if (refused !== null) return { kind: 'lost', why: mayNotUse(me.uid, refused) };
  const mine = typeof now !== 'string' && me.stateId !== null && owner.stateId !== undefined ? sameFolderId(me.stateId, owner.stateId) : me.stateDir === dir;
  if (now === 'denied') return cantRead(root, dir, mine, me, env);
  if (gone) return { kind: 'lost', why: ANOTHER };
  // A1-3: a recorded folder inside the checkout vouches for nothing: this run's own is refused as withApplyLock refuses it,
  // and another per-user folder's record there no longer counts as holding the transaction
  const inside = await assertStateDirOutside(await realpath(root), { XDG_CONFIG_HOME: path.dirname(dir) }).then(() => null, (e: unknown) => e);
  if (inside !== null) {
    if (mine) throw inside;
    return { kind: 'lost', why: INSIDE_CHECKOUT };
  }
  const holds = await recordHolds(root, dir, id);
  if (holds === 'unreadable') return cantRead(root, dir, mine, me, env);
  // this run's own record file isn't one izzy-ds wrote (a link, writable by others, not JSON): its own way out comes first
  if (holds instanceof Error) {
    if (mine) throw ownError ?? holds; // as this run spells its folder
    return { kind: 'lost', why: NO_LONGER };
  }
  if (holds === 'yes') return mine ? { kind: 'me' } : { kind: 'other', reachable: true, why: '' };
  return { kind: 'lost', why: NO_LONGER };
}
// Row 6: the recorded folder (or one on the way to it) this uid can't enter. Its own to chmod: `unreadable`, naming it. Another
// uid's: when it is this run's own per-user folder (a run under sudo left it root's), round 11's ownership pre-check names
// the chown (rule 1(d)); otherwise it is a folder this uid may not use (`lost`), never a chmod it can't make.
async function cantRead(root: string, dir: string, mine: boolean, me: Me, env: NodeJS.ProcessEnv): Promise<Decision> {
  const folder = await blockedOn(dir);
  const st = await lstat(folder).catch(() => null);
  if (st === null || st.uid === me.uid) return { kind: 'unreadable', folder };
  if (mine) await assertOwnState(root, env);
  return { kind: 'lost', why: mayNotUse(me.uid, `${folder} belongs to uid ${st.uid}`) };
}
const MISSING = ", which isn't here";
const ANOTHER = ", which isn't the folder that held it when the apply began";
const NO_LONGER = ', which no longer holds it';
const INSIDE_CHECKOUT = ", which is inside the checkout, where the repository's own files could stand in for its records";
const mayNotUse = (uid: number, why: string) => `, which uid ${uid} may not use (${why})`;
// Row 3: mayUse's refusal of `dir`'s parent as the per-user folder of `uid` (its first clause), or null when it may use it.
async function refusedFor(dir: string, uid: number): Promise<string | null> {
  return mayUse({ XDG_CONFIG_HOME: path.dirname(dir) }, process.platform, uid).then(
    () => null,
    (e: unknown) => messageOf(e).split('; ')[0]!,
  );
}
// Whether the record in the per-user folder `dir` holds the transaction `id` for this repo: 'unreadable' when this uid can't
// read it (row 6); the refusal when the file there isn't a record izzy-ds wrote.
async function recordHolds(root: string, dir: string, id: string): Promise<'yes' | 'no' | 'unreadable' | Error> {
  const env = { XDG_CONFIG_HOME: path.dirname(dir) };
  try {
    return (await readRecords(dir, env)).get(await realpath(root))?.id === id ? 'yes' : 'no';
  } catch (e) {
    return codeOf(e) === 'EACCES' ? 'unreadable' : e instanceof Error ? e : new Error(String(e));
  }
}
// Row 6: the folder on the way to `dir` that this uid can't enter: the deepest one it can look at, whose next part it can't;
// `dir` itself when every part can be looked at but `dir` can't be read.
async function blockedOn(dir: string): Promise<string> {
  for (let p = '/', rest = dir.split('/').filter(Boolean); rest.length > 0; ) {
    const next = path.posix.join(p, rest.shift()!);
    if ((await lstat(next).then(() => null, (e: unknown) => codeOf(e))) === 'EACCES') return p;
    p = next;
  }
  return dir;
}

// The staging folder's owner.json, read only and never through a link: its owner; `unreadable` with the uid that owns it
// when another uid's file can't be read (round 14, row 7); null when it is absent or not one izzy-ds wrote for this folder.
async function readOwner(root: string, id: string): Promise<Owner | { unreadable: Owner } | null> {
  try {
    const realRoot = await resolveInside(root, '.');
    const abs = path.join(realRoot, ...ownerFile(id).split('/'));
    const st = await lstat(abs).catch(async (e: unknown) => {
      if (codeOf(e) !== 'EACCES') return null;
      const folder = await lstat(path.join(realRoot, ...stagingDir(id).split('/'))).catch(() => null);
      return folder === null ? null : { unreadableBy: folder };
    });
    if (st === null) return null;
    if ('unreadableBy' in st) return st.unreadableBy.uid === process.getuid?.() ? null : { unreadable: { uid: st.unreadableBy.uid, gid: st.unreadableBy.gid, stateDir: undefined } };
    if (!st.isFile()) return null;
    let raw: string;
    try {
      raw = await readTextSafe(root, ownerFile(id));
    } catch (e) {
      if (codeOf(e) === 'EACCES' && st.uid !== process.getuid?.()) return { unreadable: { uid: st.uid, gid: st.gid, stateDir: undefined } };
      return null;
    }
    const parsed = ownerSchema.safeParse(JSON.parse(raw));
    if (!parsed.success || parsed.data.id !== id) return null;
    const o = parsed.data;
    return { uid: o.uid, stateDir: o.stateDir, stateId: o.stateId, user: o.user, gid: o.gid };
  } catch {
    return null;
  }
}

// Round 18 (finding 3): a staging folder's owner.json counts only where no uid but its folders' owners could have put it
// there: no link on the way, and no folder or file from `.izzy-ds/staging` down writable by a group or any uid (a folder's
// sticky bit aside). Otherwise the folder is unclaimed: it never blocks, and --adopt lists it (or, where this run can't mark
// it kept, the sweep names it once, with no way out), so no planted owner.json sends a run to an --adopt that can't finish.
async function trustedOwner(root: string, id: string): Promise<Owner | { unreadable: Owner } | null> {
  if (process.platform !== 'win32') {
    const realRoot = await resolveInside(root, '.').catch(() => null);
    if (realRoot === null) return null;
    for (const rel of [STAGING_ROOT, stagingDir(id), backupPath(id, '.izzy-ds'), ownerFile(id)]) {
      const st = await lstat(path.join(realRoot, ...rel.split('/'))).catch(() => null);
      if (st === null) continue;
      if (st.isSymbolicLink() || ((st.mode & 0o022) !== 0 && !(st.isDirectory() && (st.mode & 0o1000) !== 0))) return null;
    }
  }
  return readOwner(root, id);
}

// The refusal for a run whose transaction this isn't (ownerOf), and its way out. It never names a chown, and never a folder
// mayUse refuses for the uid that would run it (round 16, row 3):
// - `other`, reachable: the one way out that reaches its record however sudo treats HOME, the command as its owner (round
//   14, row 3: `sudo` for root, `sudo -u <name>`, the name this machine has for the uid (round 15, row 6), or on Linux, for a
//   uid with no name here, `sudo setpriv --reuid=<uid> --regid=<gid> --clear-groups`; nothing for this run's own uid, unless
//   it runs under sudo from another uid) and XDG_CONFIG_HOME set to the folder above its recorded per-user folder;
// - `lost`, or `other` unreachable: finish it where it began, or, round 16, if that run, container or machine is gone for
//   good, `izzy-ds apply --rollback --adopt` (adoptPending), which takes it over and rolls it back by --rollback's rules;
// - `unreadable` (row 6): the folder that can't be entered, its chmod, then --rollback (round 18: no --adopt, which row 9
//   refuses with the same chmod).
// Round 16 removed round 15's steps by hand: followed in a shell they overwrote team edits and went through the team's links.
const ELSEWHERE = 'if izzy-ds ran in a container or on another machine, finish it there';
// Global constraint "Printed commands" (PR #21 fix round 2d): every command this module prints names a pinned izzy-ds,
// cliCommand's form for this repo (its packageDir read from the config, else '.'). Each exported entry works it out once
// (withCli) and every message reads it through cli(); nested entries reuse it. The local install's form is printed as an
// absolute path: a way out may be run under sudo or from a folder below the root, where `./node_modules/.bin` would not
// resolve. Outside an entry (no store) it is the npx form, which always runs this version.
// Codex review A2-1: a way out that changes identity (a `sudo …` prefix, or `… as uid <n>`) never names the checkout's
// executable: whoever can write the checkout's node_modules could run code as that uid before any ownership check. Nor the
// plain `npx izzy-ds@<v>`: npm exec runs the local project's install when its version matches (npm-exec docs; probe in
// the ledger's b/red/A2-1-npx-probe.txt). `--prefix=/` makes npm look for the local project at `/`, so it runs the pinned
// version from npm's cache or the registry, with the shell's folder kept as the command's.
// Codex review A2-11: an entry run from a shell in another folder than the root (`--root ../B` from A) prints the root
// it worked on, `--root <abs>`, so the printed command, followed from that shell, finishes the same transaction.
const printedForms = new AsyncLocalStorage<{ plain: string; pinned: string }>();
const shellFolder = new AsyncLocalStorage<string>();
const cli = () => printedForms.getStore()?.plain ?? `npx izzy-ds@${kitVersion()}`;
/** The command for a way out run as `prefix` (`''`: as the reader; any other, or null for `as uid <n>`: another uid). */
// Outside withCli (no exported entry runs there) the root isn't known, so no form is printed that would run on `/`.
const cliAs = (prefix: string | null) => {
  if (prefix === '') return cli();
  const pinned = printedForms.getStore()?.pinned;
  if (pinned === undefined) throw new Error('a way out run as another uid is printed only inside withCli, which names the root');
  return pinned;
};
const PINNED_START = 'env -C /';
/**
 * Runs `fn` with `cwd` as the folder of the shell that reads what the lifecycle entries print (the CLI's current folder):
 * a printed way out then names the project root with `--root` when it is another folder. Outside it, nothing is added.
 */
export function printingFrom<T>(cwd: string, fn: () => Promise<T>): Promise<T> {
  return shellFolder.run(cwd, fn);
}
async function withCli<T>(root: string, pkgRoot: string | undefined, fn: () => Promise<T>): Promise<T> {
  if (printedForms.getStore() !== undefined) return fn();
  let packageDir = '.';
  try {
    packageDir = parseConfig(await readTextSafe(root, CONFIG_PATH)).packageDir ?? '.';
  } catch {
    // no config yet (init's first plan creates it), or one that can't be read: the root's install, else the npx form
  }
  const shell = shellFolder.getStore();
  const realRoot = await realpath(root).catch(() => path.resolve(root));
  // the reader's own form is printedCli's (cross item d/1a; R1-10, R3-11, R4-2): the local install by its absolute path
  // (`.cmd`, PowerShell-quoted, on Windows), and `--root` whenever a bare command from the shell would reach another
  // project, an unconfigured folder below a configured one included, not only when the shell is in another folder
  const plain = await printedCliOf(root, packageDir, pkgRoot, shell, { absolute: true });
  // Codex re-check R2-1: a way out run as another uid starts in `/` (`env -C /`, coreutils and BSD env alike), so npm puts
  // no `node_modules/.bin` of the reader's folder or its parents on the child's PATH (npm exec adds every one from the
  // folder it starts in up, whatever --prefix says, npm 10 and 11), and the izzy-ds launcher's `/usr/bin/env node` finds
  // no checkout-planted `node`; it always names the root, absolute, since `/` is never the project
  return printedForms.run({ plain, pinned: `${PINNED_START} npx --prefix=/ izzy-ds@${kitVersion(pkgRoot)} --root ${shellWord(realRoot)}` }, fn);
}
type Subject = { journal: true } | { staging: string };
const subjectText = (s: Subject) => (s && 'staging' in s ? `${stagingDir(s.staging)} holds` : `${JOURNAL_PATH} records`);
const headOf = (subject: Subject, id: string, owner: Owner, why: string) =>
  `${subjectText(subject)} an apply in progress (${id}) that ${owner.uid === 0 ? 'root' : `uid ${owner.uid}`} began` +
  `${owner.stateDir === undefined ? '' : `, with its record in ${owner.stateDir}${why}`}; izzy-ds finishes a transaction only as the uid that ` +
  'began it, from that record, so nothing was changed: ';
// This run's own command prefix, as it ran (`sudo`, `sudo -u <name>` under sudo from another uid, else nothing).
const selfPrefix = async (me: Me, env: NodeJS.ProcessEnv) => (await asOwner({ uid: me.uid, stateDir: undefined }, me, env)) ?? '';
// --adopt with no prefix: whoever follows it takes the transaction over as their own uid, which its checks then decide (under
// sudo, root's rule (a) would refuse it in a repo the developer owns, so `sudo` is never put in front of it)
const adoptWayPlain = () => `if that run, container or machine is gone for good, run ${cli()} apply --rollback --adopt`;
// Round 17, row 3: a way out names the uid that can finish it. A transaction root began in a checkout root's rule (a) lets it
// work in (the top folder and `.izzy-ds` root's) is taken over by root, so the --adopt way out printed to another uid, or to
// root under sudo, runs it as root, with root's recorded folder (as the run-as-owner way out does, whether sudo keeps HOME
// or resets it); anywhere else, whoever follows it takes it over as their own uid.
// Round 18 (finding 4): from the reader's view too. A run under sudo as a uid other than root (`sudo -u <name>`) prints its
// own --adopt as that uid, with the parent of the per-user folder it uses, so whoever typed the sudo doesn't run it as
// themselves; root under sudo never gets `sudo` (rule (a) would refuse it in a repo the developer owns).
async function adoptWay(root: string, owner: Owner | undefined, me: Me, env: NodeJS.ProcessEnv): Promise<string> {
  const prefix = await adoptPrefix(root, owner, me, env);
  if (prefix === '') {
    const self = me.uid === 0 ? '' : await selfPrefix(me, env);
    if (self === '') return adoptWayPlain();
    const xdg = me.stateDir !== null && (await refusedFor(me.stateDir, me.uid)) === null ? `env XDG_CONFIG_HOME=${shellWord(path.dirname(me.stateDir))} ` : '';
    return `if that run, container or machine is gone for good, run ${self}${xdg}${cliAs(self)} apply --rollback --adopt`;
  }
  const dir = owner?.stateDir;
  const xdg = dir !== undefined && (await refusedFor(dir, 0)) === null ? `env XDG_CONFIG_HOME=${shellWord(path.dirname(dir))} ` : '';
  return `if that run, container or machine is gone for good, run ${prefix}${xdg}${cliAs(prefix)} apply --rollback --adopt`;
}
async function adoptPrefix(root: string, owner: Owner | undefined, me: Me, env: NodeJS.ProcessEnv): Promise<string> {
  if (owner?.uid !== 0 || process.platform === 'win32') return '';
  if (me.uid === 0 && !(env.SUDO_UID !== undefined && env.SUDO_UID !== '0')) return ''; // root itself, not under sudo
  return (await rootMayWork(root)) ? 'sudo ' : '';
}
// Rule (a), read only: root may start work here (the top folder and `.izzy-ds` are root's, or `.izzy-ds` is absent).
async function rootMayWork(root: string): Promise<boolean> {
  const realRoot = await realpath(root).catch(() => null);
  if (realRoot === null) return false;
  for (const p of [realRoot, path.join(realRoot, '.izzy-ds')]) {
    const st = await lstat(p).catch(() => null);
    if (st !== null && st.uid !== 0) return false;
  }
  return true;
}
// The copies a staging folder holds, read only and never through a link: each regular file under it, but in its own
// `.izzy-ds` folder, as the path it is a copy of.
async function copiesIn(realRoot: string, id: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (rel: string): Promise<void> => {
    const abs = path.join(realRoot, ...stagingDir(id).split('/'), ...(rel === '' ? [] : rel.split('/')));
    for (const name of (await readdir(abs).catch(() => [] as string[])).sort()) {
      const r = rel === '' ? name : `${rel}/${name}`;
      if (r === '.izzy-ds') continue;
      const st = await lstat(path.join(abs, name)).catch(() => null);
      if (st?.isDirectory()) await walk(r);
      else if (st?.isFile() && isProjectEditPath(r)) out[r] = backupPath(id, r);
    }
  };
  await walk('');
  return out;
}
async function asOwner(owner: Owner, me: Me, env: NodeJS.ProcessEnv): Promise<string | null> {
  const underSudo = env.SUDO_UID !== undefined && env.SUDO_UID !== String(me.uid);
  if (owner.uid === me.uid && !underSudo) return '';
  if (owner.uid === 0) return 'sudo ';
  const name = await userNameOf(owner.uid); // round 15, row 6: never the recorded name, which repo content can change
  if (name !== null) return `sudo -u ${shellWord(name)} `;
  if (process.platform === 'linux' && owner.gid !== undefined) return `sudo setpriv --reuid=${owner.uid} --regid=${owner.gid} --clear-groups `;
  return null;
}
async function refusalOf(root: string, subject: Subject, id: string, owner: Owner, decision: Exclude<Decision, { kind: 'me' }>, me: Me, env: NodeJS.ProcessEnv): Promise<PlanError> {
  const self = await selfPrefix(me, env);
  if (decision.kind === 'unreadable') {
    // round 18 (finding 4): no `or … --adopt`: with the folder unreadable, row 9's --adopt refuses with this same chmod
    return new PlanError(
      'pending',
      `${headOf(subject, id, owner, `, which uid ${me.uid} can't read (${decision.folder} can't be entered)`)}make it readable again (chmod u+rwx ` +
        `${shellWord(decision.folder)}), then run ${self}${cliAs(self)} apply --rollback`,
    );
  }
  const head = headOf(subject, id, owner, decision.why);
  if (decision.kind === 'lost' || (!decision.reachable && decision.unread !== true)) return new PlanError('pending', `${head}${ELSEWHERE}; ${await adoptWay(root, owner, me, env)}`);
  const dir = owner.stateDir;
  const as = await asOwner(owner, me, env);
  const xdg = dir === undefined ? '' : `env XDG_CONFIG_HOME=${shellWord(path.dirname(dir))} `;
  const run =
    as === null
      ? `run ${cliAs(null)} apply --rollback as uid ${owner.uid}${dir === undefined ? '' : `, with XDG_CONFIG_HOME=${shellWord(path.dirname(dir))}`}`
      : `run ${as}${xdg}${cliAs(as)} apply --rollback`;
  // round 17, row 3: a recorded folder this run can't read may no longer hold the record: --adopt too, as the uid that can.
  // Round 18 (finding 4): that uid is its owner, the one that can read the folder (row 9: --adopt by anyone else refuses on
  // the lock it can't check), so it is the owner's --adopt, from that folder, unless root may take it over (rule (a)).
  if (decision.unread === true) {
    const rootWay = await adoptPrefix(root, owner, me, env);
    const gone = 'if that run, container or machine is gone for good, run ';
    const adopt =
      rootWay !== ''
        ? await adoptWay(root, owner, me, env)
        : as === null
          ? `${gone}${cliAs(null)} apply --rollback --adopt as uid ${owner.uid}${dir === undefined ? '' : `, with XDG_CONFIG_HOME=${shellWord(path.dirname(dir))}`}`
          : `${gone}${as}${xdg}${cliAs(as)} apply --rollback --adopt`;
    return new PlanError('pending', `${head}${run}; ${ELSEWHERE}; ${adopt}`);
  }
  return new PlanError('pending', `${head}${run}; ${ELSEWHERE}`);
}
// Round 14, row 7: another uid's state this run can't read (a umask of 077 when it was written, before row 7's modes).
async function notReadable(what: string, owner: Owner, me: Me, env: NodeJS.ProcessEnv): Promise<PlanError> {
  const who = owner.uid === 0 ? 'root' : `uid ${owner.uid}`;
  const as = await asOwner(owner, me, env);
  const run = as === null ? `run ${cliAs(null)} apply --rollback as uid ${owner.uid}` : `run ${as}${cliAs(as)} apply --rollback`;
  return new PlanError(
    'pending',
    `${what} belongs to ${who}, and uid ${me.uid} can't read it: it may hold an apply in progress that ${who} began; izzy-ds finishes a transaction only as ` +
      `the uid that began it, so nothing was changed: ${run}; ${ELSEWHERE}`,
  );
}

// The journal as it is now, read only and never through a link, or null (the checks that read it refuse later); round 14,
// row 7: `unreadable`, with the uid that owns it, when it, or `.izzy-ds`, is another uid's and this run can't read it.
async function journalNow(root: string): Promise<Journal | { unreadable: Owner } | null> {
  let realRoot: string;
  try {
    realRoot = await realpath(root);
  } catch {
    return null;
  }
  const uid = process.getuid?.();
  const theirs = (st: Stats | null) => (st !== null && uid !== undefined && st.uid !== uid ? { unreadable: { uid: st.uid, gid: st.gid, stateDir: undefined } } : null);
  try {
    for (const rel of ['.izzy-ds', JOURNAL_PATH]) if ((await lstat(path.join(realRoot, ...rel.split('/'))).catch(() => null))?.isSymbolicLink()) return null;
    return await loadJournal(root);
  } catch {
    // it can't be read: unreadable when what stops this run is another uid's (the journal, or `.izzy-ds` it can't enter)
    const file = await lstat(path.join(realRoot, ...JOURNAL_PATH.split('/'))).catch((e: unknown) => (codeOf(e) === 'EACCES' ? ('denied' as const) : null));
    if (file === 'denied') return theirs(await lstat(path.join(realRoot, '.izzy-ds')).catch(() => null));
    if (file === null || !file.isFile()) return null;
    const readable = await readFile(path.join(realRoot, ...JOURNAL_PATH.split('/'))).then(() => true, (e: unknown) => codeOf(e) !== 'EACCES');
    return readable ? null : theirs(file);
  }
}

// This repo's per-user record, read only (nothing is made): `record`, or null: none, or a folder or file that isn't this
// user's (assertOwnState and the record checks name those; `error`: a record file that isn't one izzy-ds wrote, which the
// gate names when it is the recorded one). Round 16, row 5: through mayUse, as every reader that vouches for a record: a
// per-user folder mayUse refuses vouches for nothing.
async function recordHere(root: string, env: NodeJS.ProcessEnv): Promise<{ record: PendingRecord | null; error?: Error }> {
  let dir: string;
  try {
    dir = userStateDir(env);
    await mayUse(env, process.platform);
    const st = await lstat(dir);
    const uid = process.getuid?.();
    if (!st.isDirectory() || (process.platform !== 'win32' && uid !== undefined && st.uid !== uid)) return { record: null };
  } catch {
    return { record: null };
  }
  try {
    // Codex review A1-3: a per-user folder inside the checkout vouches for nothing, so its record never makes a transaction
    // this run's; the refusal is reported, as withApplyLock gives it
    const realRoot = await realpath(root);
    await assertStateDirOutside(realRoot, env);
    return { record: (await readRecords(dir, env)).get(realRoot) ?? null };
  } catch (e) {
    return { record: null, ...(e instanceof PlanError ? { error: e } : {}) };
  }
}

// What is pending in this repo, decided before anything is written, read only. Round 16, row 3: this run's own record is
// asked first, for the journal's `pending` as for a staging folder; it alone makes a transaction this run's.
// - `other`: a transaction this run's record doesn't hold, from the journal's `pending`, or, with no `pending` (lost, or set
//   to null), from a staging folder's owner.json (row 1: never `mine`, whatever uid it names), with the refusal ownerOf's
//   answer builds (`decision`, which adoptPending reads; `id`: its digest). `own` (issue #234): this run's own unfinished
//   transaction, which a journal checked out since no longer names; --rollback finishes that one first;
//   With no uid (Windows) no `pending` is classed as another's: `own` is asked for all the same, and `lost` is the refusal
//   that --rollback gives for a `pending` this run's record doesn't hold;
// - `mine`: this run's own, held by the journal (`journal`) or by its per-user record alone (`record`, round 13, row 3;
//   `marked`: a rollback under way), or a remove it committed whose journal something else changed since (`removal`, issue #234:
//   whatever entry that journal ends with);
// - null: none. A staging folder that is kept, or of a plan the journal lists as applied, holds nothing pending; one with no
//   owner.json never blocks (the sweep names it, with --adopt).
type Pending =
  | { other: PlanError; decision?: Exclude<Decision, { kind: 'me' }>; id?: string; owner?: Owner; subject?: 'journal' | 'staging'; own?: PendingRecord }
  | { mine: string; held: 'journal'; lost?: PlanError }
  | { mine: string; held: 'record'; marked: boolean }
  | { mine: string; held: 'removal' };
async function pendingHere(root: string, env: NodeJS.ProcessEnv, planning = false): Promise<Pending | null> {
  const read = await journalNow(root);
  const me = await whoAmI(env);
  if (read !== null && 'unreadable' in read) return me === null ? null : { other: await notReadable(JOURNAL_PATH, read.unreadable, me, env) };
  const journal = read;
  const pending = journal?.pending ?? null;
  const own = await recordHere(root, env);
  const record = own.record;
  if (pending !== null) {
    if (me !== null && pending.uid !== undefined) {
      const owner = ownerFromPending(pending);
      // round 18 (finding 1): a record this run wrote as `listed` for another uid's transaction (a listing that stopped before
      // it ended the journal's pending) never makes that transaction this run's: its refusal stays the other uid's
      const holds = record !== null && isOwnPending(pending, record) && (record.listed === undefined || pending.uid === me.uid);
      const decision = await ownerOf(root, owner, me, pending.id, holds, env, own.error);
      const mine = decision.kind === 'me' ? null : await unnamed(root, record, journal!);
      if (decision.kind !== 'me') return { other: await refusalOf(root, { journal: true }, pending.id, owner, decision, me, env), decision, id: pending.id, owner, subject: 'journal', ...(mine === null ? {} : { own: mine }) };
    }
    if (me === null && (record === null || !isOwnPending(pending, record))) {
      const mine = await unnamed(root, record, journal!);
      return mine === null ? { mine: pending.id, held: 'journal', lost: recordLost(pending) } : { other: recordLost(pending), id: pending.id, subject: 'journal', own: mine };
    }
    return { mine: pending.id, held: 'journal' };
  }
  const applied = (id: string) => journal?.entries.some((e) => e.id === id) === true;
  // round 14, row 5: this run's own record outranks any owner.json: the transaction it holds is this run's (Codex A2-5:
  // unless the record itself says it finished, as the journal lists)
  // issue #234: nor does that entry count while the record is marked rolling back: --rollback finishes that rollback first
  if (record !== null && (isMarked(record) || !(journal != null && completedIn(record, journal))) && !(await removalLeft(root, record))) return { mine: record.id, held: 'record', marked: isMarked(record) };
  if (record !== null && journal !== null && completedIn(record, journal) && removalJournalMoved(record, await stateDigest(root, JOURNAL_PATH))) return { mine: record.id, held: 'removal' };
  if (me === null) return null;
  const realRoot = await realpath(root).catch(() => null);
  if (realRoot === null || !(await realFolder(realRoot, '.izzy-ds')) || !(await realFolder(realRoot, STAGING_ROOT))) return null;
  for (const name of (await readdir(path.join(realRoot, STAGING_ROOT)).catch(() => [] as string[])).sort()) {
    const id = `sha256:${name}`;
    if (!DIGEST_PATTERN.test(id) || applied(id) || (await isKept(root, id))) continue;
    const owner = await trustedOwner(root, id);
    if (owner === null) {
      // round 14, row 4: no owner.json claims it, so it never blocks (the sweep names it). Codex re-check 3, S1-3: an empty one
      // is the one exception, for publication: a begin makes its folder empty, then writes owner.json first into it, and its
      // record may be in a per-user folder this run can't see, so a new plan could replace the one that apply is starting. A
      // folder with anything in it (copies, an owner.json that claims nothing) still never blocks (round 14, row 6; round 18)
      if (planning && (await beginning(realRoot, id))) {
        return { other: new PlanError('pending', `${stagingDir(id)} holds nothing yet, as a folder an apply is starting in does, so izzy-ds publishes no plan; if no izzy-ds run (here, in a container or on another machine) has it pending, remove that folder, then run the command again`) };
      }
      continue;
    }
    if ('unreadable' in owner) return { other: await notReadable(stagingDir(id), owner.unreadable, me, env) };
    // row 1: this run's record doesn't hold it (it would have been `mine` above), so it is never this run's
    const decision = await ownerOf(root, owner, me, id, false, env, own.error);
    if (decision.kind !== 'me') return { other: await refusalOf(root, { staging: id }, id, owner, decision, me, env), decision, id, owner, subject: 'staging' };
  }
  return null;
}

// S1-3: a staging folder as a begin leaves it before owner.json is in place: empty, or holding only its `.izzy-ds` folder with
// nothing but temp files (writeFileSafe's `.izzy-tmp-` names) in it.
async function beginning(realRoot: string, id: string): Promise<boolean> {
  const at = path.join(realRoot, ...stagingDir(id).split('/'));
  const top = await readdir(at).catch(() => null);
  if (top === null || top.some((n) => n !== '.izzy-ds')) return false;
  if (top.length === 0) return true;
  const inner = await readdir(path.join(at, '.izzy-ds')).catch(() => null);
  return inner !== null && inner.every((n) => n.startsWith('.izzy-tmp-'));
}

// A record whose rollback is under way: marked rolling back, its kept list recorded, or (round 17, row 1) its copies listed
// and kept because its steps couldn't be tied to the journal's `pending`. --rollback finishes it; no apply starts over it.
const isMarked = (r: PendingRecord) => r.kept !== undefined || r.rollingBack === true || r.listed !== undefined;

// Issue #234: whether the journal's `pending` is the very transaction `record` holds. A plan can be applied twice (a retry, or a
// shared plan a teammate applies), under one id: the time it began tells them apart. The backups are recordMatching's to compare.
const isOwnPending = (pending: PendingTransaction | null | undefined, record: PendingRecord): pending is PendingTransaction =>
  pending != null && pending.id === record.id && pending.startedAt === record.startedAt;

// Issue #234: `record` while it holds an unfinished transaction that isn't the one `journal` names as pending; else null.
async function unnamed(root: string, record: PendingRecord | null, journal: Journal): Promise<PendingRecord | null> {
  if (record === null || journal.pending === null || isOwnPending(journal.pending, record)) return null;
  return completedIn(record, journal) || (await removalLeft(root, record)) ? null : record;
}

// Rounds 12 and 13, row 1: who may run here, decided before anything is written (the lock included).
// (b) A transaction belongs to the uid that began it, from the per-user folder it recorded. Any other run that finds it
//     pending, in the journal or (its `pending` lost) in staging, is refused, and told the one way out; never a chown.
// (c) Its owner may always finish it: in the journal, or in its own record alone (round 13, row 2). As root, that skips (a)
//     and the pre-checks below; what it writes gets the owner of the folder that holds it (ownLikeFolder).
// (a) Otherwise root never starts work in a repo another uid owns (assertRootMayStart), no run writes a per-user folder in
//     a HOME another uid owns (round 13, row 1(c)), and every run gets round 11's ownership pre-check: with no other uid's
//     transaction pending, a chown is named only for repo state, and for this user's own per-user folder (row 1(d)).
async function assertMayRun(root: string, env: NodeJS.ProcessEnv): Promise<void> {
  const found = await pendingHere(root, env);
  if (found !== null && 'other' in found && found.own === undefined) throw found.other;
  const uid = process.getuid?.();
  if (uid === undefined || process.platform === 'win32') return;
  if (uid === 0 && found !== null) return;
  await assertMayWrite(root, env, uid);
}
// (a), and round 14, row 10: what every run checks before it writes anything, an apply's and a planning run's alike.
async function assertMayWrite(root: string, env: NodeJS.ProcessEnv, uid: number): Promise<void> {
  await assertRootMayStart(await realpath(root), env, uid);
  await mayUse(env, process.platform, uid); // round 15, row 1: the one decision, as every writer of the folder makes it
  await assertOwnState(root, env);
}

/**
 * Round 14, row 2: the transaction gate of `izzy-ds apply` and `--rollback` (assertMayRun), for the CLI to run first,
 * before consent and before anything is made, the per-user folder included. Reads only.
 */
export async function assertApplyMayStart(root: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  await withCli(root, undefined, () => assertMayRun(root, env));
}

const unfinishedOwn = (r: PendingRecord) => (isMarked(r) ? rollbackUnfinished(r.id) : stoppedApply(r.id));
// The refusal a planning run gives for what pendingHere found, or null when nothing is pending.
async function refusalFor(root: string, found: Pending | null): Promise<PlanError | null> {
  if (found === null) return null;
  if ('other' in found) return found.own === undefined ? found.other : unfinishedOwn(found.own);
  if (found.held === 'journal') return new PlanError('pending', `an interrupted apply (${found.mine}) is pending; run ${cli()} apply --rollback`);
  if (found.held === 'removal') return removeJournalChanged(root, found.mine, true);
  return found.marked ? rollbackUnfinished(found.mine) : stoppedApply(found.mine);
}

/**
 * `izzy-ds doctor` (review 1 D04): what a planning run would refuse for, from the same read-only classification of the
 * journal, the per-user record and the staging folders (pendingHere), with its way out; null when nothing is pending. Reads
 * only: unlike assertMayPlan it skips the pre-checks a run makes before it writes. `plain` is the command form the reader's
 * own way out is stored in (doctor's cliCommand form, which its printer rewrites); another uid's way out is the pinned form.
 */
export async function pendingRefusal(root: string, env: NodeJS.ProcessEnv, plain: string, pkgRoot?: string): Promise<PlanError | null> {
  const realRoot = await realpath(root).catch(() => path.resolve(root));
  // a journal that does not load is no refusal here: doctor asks journalRefusal for it (the planner throws on that load)
  return printedForms.run({ plain, pinned: `${PINNED_START} npx --prefix=/ izzy-ds@${kitVersion(pkgRoot)} --root ${shellWord(realRoot)}` }, () =>
    planningRefusal(root, env, () => loadJournal(root).catch(() => null), async () => (await recordHere(root, env)).record),
  );
}

/**
 * `izzy-ds doctor` (review 2 Y03): the journal that is there and does not load, with the way out `apply --rollback` names
 * for it (journalOrWayOut; a planning run refuses on the same load, without one); null when it is absent or loads. A
 * pendingRefusal of null alone can't tell: journalNow reads such a journal as none. Reads only.
 */
export async function journalRefusal(root: string, plain: string, pkgRoot?: string): Promise<Error | null> {
  const realRoot = await realpath(root).catch(() => path.resolve(root));
  return printedForms.run({ plain, pinned: `${PINNED_START} npx --prefix=/ izzy-ds@${kitVersion(pkgRoot)} --root ${shellWord(realRoot)}` }, () => journalOrWayOut(root).then(() => null, (e: unknown) => e as Error));
}

/**
 * Round 13, rows 1 and 3: a planning run refuses, before it writes, while anything is pending in this repo: another run's
 * transaction with its way out (row 1(b)), or one whose record is lost (round 16, row 1: --adopt); this user's own, in the
 * journal or in its per-user record alone (marked or not), naming only `run izzy-ds apply --rollback`, which finishes it, so
 * no stale plan is followed by a fresh one over its copies.
 */
export async function assertMayPlan(root: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  await withCli(root, undefined, () => mayPlan(root, env));
}
// What a planning run refuses for (mayPlan) and what doctor reports as pending (pendingRefusal), one rule for both: what
// pendingHere found, then a remove stopped in its clean-up. Reads only, given readers that read only: `journal` (the
// planner's throws on a journal that does not load, doctor's gives null) and `record`, this user's record of this repo
// (the planner's ownRecord, as finishRemove reads it; doctor's recordHere, which makes no per-user folder).
async function planningRefusal(root: string, env: NodeJS.ProcessEnv, journal: () => Promise<Journal | null>, record: () => Promise<PendingRecord | null>): Promise<PlanError | null> {
  const refusal = await refusalFor(root, await pendingHere(root, env, true));
  if (refusal !== null) return refusal;
  // Task 16: a remove stopped in its clean-up is finished by the next apply before anything is planned over it
  // R01: one this user's record proves; any other journal ending in a remove is refused, never acted on
  const unfinished = unfinishedRemove(await journal());
  if (unfinished === null) return null;
  const proven = await removalRecord(unfinished, record);
  if (proven === null) return removeUnproven(root, unfinished.id);
  return removeUnfinished(unfinished.id);
}
async function mayPlan(root: string, env: NodeJS.ProcessEnv): Promise<void> {
  const refusal = await planningRefusal(root, env, () => loadJournal(root), () => ownRecord(root, env));
  if (refusal !== null) throw refusal;
  // round 14, row 10: the checks every run makes before it writes (root's rule (a), row 1(c), round 11's ownership
  // pre-check), so a planning run names the chown too, never a raw EACCES
  const uid = process.getuid?.();
  if (uid !== undefined && process.platform !== 'win32') await assertMayWrite(root, env, uid);
}

// Round 12, row 1(c), and round 13, row 5: what root writes or restores for its own transaction gets the owner of the folder
// that holds it, so the repo stays its user's. Only as root, only when that folder isn't root's, and never through a link
// (lchown of the path). ownPathLikeFolder does it for every level of a path from the top, the folders root made on the way
// (`.izzy-ds/staging/<hex>` and those under it) included, then the file.
async function ownLikeFolder(root: string, rel: string): Promise<void> {
  if (process.getuid?.() !== 0) return;
  const abs = path.join(await resolveInside(root, '.'), ...rel.split('/'));
  const holder = await stat(path.dirname(abs)).catch(() => null);
  const st = await lstat(abs).catch(() => null);
  if (holder === null || st === null || st.isSymbolicLink() || holder.uid === 0) return;
  if (st.uid !== holder.uid || st.gid !== holder.gid) await lchown(abs, holder.uid, holder.gid);
}
async function ownPathLikeFolder(root: string, rel: string): Promise<void> {
  if (process.getuid?.() !== 0) return;
  const segments = rel.split('/');
  for (let i = 1; i <= segments.length; i++) await ownLikeFolder(root, segments.slice(0, i).join('/'));
}

// Round 11, rows 2 and 4: before an apply, a resume or a --rollback writes anything (its lock included), everything it will
// write to or remove must belong to the user running it: the per-user folder with every record and lock in it, `.izzy-ds`
// with everything in it, and each folder the apply created for a journaled path. A killed `sudo izzy-ds apply` leaves them
// root's, and every later run would fail on them one at a time (EACCES), however often it is run. One refusal names them
// all in one `sudo chown -R`; under sudo it names the first and says to run izzy-ds as its owner. Reads only: lstat, never
// through a link (a link there is refused later, by the checks that read it). PR #21 review (round 18's open point): a
// `.izzy-ds/staging/<hex>` folder no record of this user's claims is never in a chown target: another uid's copies in it
// would become this user's, so adoptable (rule 1(b)). It is named on its own, with no chown, and never blocks by itself
// (the sweep and --adopt name it as round 17, row 5 says); the rest keeps its chown, naming the folders that hold such a
// folder alone (no -R). `uid`: the run's (a test passes another, standing in for a user who isn't the files' owner).
export async function assertOwnState(root: string, env: NodeJS.ProcessEnv, uid = process.getuid?.()): Promise<void> {
  await withCli(root, undefined, () => ownState(root, env, uid));
}
async function ownState(root: string, env: NodeJS.ProcessEnv, uid: number | undefined): Promise<void> {
  if (uid === undefined || process.platform === 'win32') return;
  // Codex review A2-9: nothing under `.izzy-ds` is probed or named in a chown unless it is a real folder (or absent):
  // through a link, the folders looked at, and the advice, would be another checkout's. A link or a file there is not
  // this check's to refuse: it returns with no advice, and the checks that read the state next refuse it as they always
  // have (the journal read, assertStateFilesReal), each with its own code and remedy.
  const realRoot = await realpath(root);
  const top = await lstat(path.join(realRoot, '.izzy-ds')).catch(() => null);
  if (top !== null && !top.isDirectory()) return;
  const found: Owned[] = [];
  let dir: string | null;
  try {
    dir = userStateDir(env);
  } catch {
    dir = null; // ensureUserStateDir names what is missing
  }
  const perUser = dir === null ? null : await foreignOwned(dir, uid, true);
  // each named whole (chown -R), with the entry another user owns in it
  if (perUser !== null) found.push({ path: dir!, uid: perUser.uid, entry: perUser.path });
  const state = path.join(realRoot, '.izzy-ds');
  const { planted, unlistable, recordRead } = await plantedStagings(realRoot, uid, dir !== null && perUser === null ? dir : null, env);
  // what no chown may take whole: an unclaimed staging folder, or a folder that can't be listed (Codex A2-7: the final
  // target list too, the folders derived from the journal's paths included). Codex re-check R1-6: and the checkout claim
  // (`.izzy-ds/apply.lock`, A1-2) with its siblings, whether or not one is there now: the chown is run later, maybe while
  // another run holds it, so `.izzy-ds` is never a chown -R target; it is named alone, with each entry in it another uid
  // owns but the claim's (foreignOutside skips those names)
  const excluded = unlistable !== null ? [unlistable.path] : planted.map((o) => o.path);
  const skip = new PathIndex([...excluded, path.join(realRoot, ...APPLY_CLAIM_PATH.split('/'))]);
  // PR #21 Opus review: another uid's .izzy-ds or staging this run can't list may hold a planted folder, so it is never in a
  // chown -R: it is named alone, and the next run, able to list it, tells its folders apart. Codex A2-8: this user's own that
  // can't be listed is never chowned at all: its permission is repaired first (below)
  found.push(...(await foreignOutside(state, uid, skip)));
  if (unlistable !== null && unlistable.mine !== true) found.push({ path: unlistable.path, uid: unlistable.uid, alone: true });
  // Codex re-check R2-10: the targets so far indexed once (whole and alone), so each journal-derived folder is checked in
  // the depth of its path, never against every target or exclusion
  const whole = new PathIndex(found.filter((o) => o.alone !== true).map((o) => o.path));
  const named = new Set(found.map((o) => o.path));
  for (const rel of await createdFolders(root, realRoot, env, dir !== null && perUser === null)) {
    const abs = path.join(realRoot, ...rel.split('/'));
    const st = await lstat(abs).catch(() => null);
    if (!st?.isDirectory() || st.uid === uid || skip.covers(abs)) continue;
    if (named.has(abs) || whole.covers(abs)) continue;
    const target: Owned = { path: abs, uid: st.uid, ...(skip.holds(abs) ? { alone: true as const } : {}) };
    found.push(target);
    named.add(abs);
    if (target.alone !== true) whole.add(abs);
  }
  if (found.length === 0) return;
  if (unlistable?.mine === true) {
    throw new PlanError(
      'user-dir',
      `${unlistable.path} is yours but izzy-ds can't list it, so it can't tell which folders in it hold another uid's copies, and no chown may take ` +
        `it yet; make it listable (chmod u+rwx ${shellWord(unlistable.path)}), then run the command again`,
    );
  }
  const refusal = ownershipRefusal(found, uid, env);
  if (unlistable !== null) {
    throw new PlanError(
      refusal.code,
      `${unlistable.path} belongs to uid ${unlistable.uid} and izzy-ds can't list it yet, so it can't tell which folders in it are yours; ` +
        `the chown below takes that folder alone, never what it holds. ${refusal.message}`,
    );
  }
  if (planted.length === 0) throw refusal;
  const one = planted.length === 1;
  const which = planted.map((o) => `${o.path}: uid ${o.uid}`).join(', ');
  const staging = path.join(realRoot, ...STAGING_ROOT.split('/'));
  // PR #21 Opus review: the sentence says only what izzy-ds could read. A record it couldn't read may claim the folder,
  // which may then hold the only copies of the developer's files from before an apply
  if (recordRead) {
    throw new PlanError(
      refusal.code,
      `${staging} holds ${one ? 'a folder' : 'folders'} another uid owns that no record of yours claims (${which}); izzy-ds leaves ${one ? 'it' : 'them'} out of the chown below and never takes ${one ? 'it' : 'them'} over. ${refusal.message}`,
    );
  }
  const why = dir === null ? "izzy-ds can't tell where your per-user folder is" : perUser !== null ? `${perUser.path} isn't yours` : `your record in ${dir} can't be read`;
  throw new PlanError(
    refusal.code,
    `${staging} holds ${one ? 'a folder' : 'folders'} another uid owns (${which}) that izzy-ds can't yet match to a record of yours, because ${why}; ` +
      `keep ${one ? 'it' : 'them'}: ${one ? 'it' : 'they'} may hold the only copies of your files from before an apply. ${one ? 'It is' : 'They are'} left out of the chown below; ` +
      `once that is done, run the command again and izzy-ds will tell whether your record claims ${one ? 'it' : 'them'}. ${refusal.message}`,
  );
}

// A folder at `abs` that this run can't list (read and enter): what it holds can't be looked at yet. lstat, never through
// a link; null when it is absent, a link, not a folder, or listable. Codex A2-8: whoever owns it; `mine` when it is this uid's.
async function unlistableFolder(abs: string, uid: number): Promise<(Owned & { mine?: true }) | null> {
  const st = await lstat(abs).catch(() => null);
  if (st === null || !st.isDirectory()) return null;
  if (await access(abs, constants.R_OK | constants.X_OK).then(() => true, () => false)) return null;
  return { path: abs, uid: st.uid, ...(st.uid === uid ? { mine: true as const } : {}) };
}

// Each `.izzy-ds/staging/<hex>` folder (a plan digest's 64 hex characters, as sweepState counts them) that holds anything
// another uid owns, itself included, while no record of this user's claims it: this user's record for the repo, read from
// `dir` (null: it can't be read, so none claims). Reads only; a link on the way, or a staging that isn't a folder, gives none.
// `unlistable` (PR #21 Opus review): `.izzy-ds` or staging when another uid owns it and this run can't list it, so none can
// be told apart yet; `recordRead`: whether this user's record was read, so an unclaimed folder is known to be unclaimed.
async function plantedStagings(
  realRoot: string,
  uid: number,
  dir: string | null,
  env: NodeJS.ProcessEnv,
): Promise<{ planted: Owned[]; unlistable: (Owned & { mine?: true }) | null; recordRead: boolean }> {
  const unlistable = (await unlistableFolder(path.join(realRoot, '.izzy-ds'), uid)) ?? (await unlistableFolder(path.join(realRoot, ...STAGING_ROOT.split('/')), uid));
  // A1-3: a record in a per-user folder inside the checkout is not read (unreadable: nothing counts as claimed)
  const records = dir === null ? null : await assertStateDirOutside(realRoot, env).then(() => readRecords(dir, env)).catch(() => null);
  const recordRead = records !== null;
  if (unlistable !== null || !(await realFolder(realRoot, STAGING_ROOT))) return { planted: [], unlistable, recordRead };
  const claimed = records?.get(realRoot)?.id ?? null;
  const planted: Owned[] = [];
  for (const name of (await readdir(path.join(realRoot, ...STAGING_ROOT.split('/'))).catch(() => [] as string[])).sort()) {
    const id = `sha256:${name}`;
    if (!DIGEST_PATTERN.test(id) || id === claimed) continue;
    const abs = path.join(realRoot, ...STAGING_ROOT.split('/'), name);
    const locked = await unlistableFolder(abs, uid); // Codex A2-8: this user's own that can't be listed hides what it holds
    if (locked?.mine === true) return { planted: [], unlistable: locked, recordRead };
    const other = await foreignOwned(abs, uid, true);
    if (other !== null) planted.push({ path: abs, uid: other.uid });
  }
  return { planted, unlistable: null, recordRead };
}

// Absolute paths, and every folder above each, for lookups in the depth of a path (Codex re-check R2-10): `holds(abs)`, a
// member strictly under `abs`; `covers(abs)`, `abs` or a folder above it a member.
class PathIndex {
  private readonly members = new Set<string>();
  private readonly above = new Set<string>();
  constructor(paths: Iterable<string>) {
    for (const p of paths) this.add(p);
  }
  add(p: string): void {
    this.members.add(p);
    for (let d = path.dirname(p); d !== p && !this.above.has(d); p = d, d = path.dirname(d)) this.above.add(d);
  }
  has(p: string): boolean {
    return this.members.has(p);
  }
  holds(abs: string): boolean {
    return this.above.has(abs);
  }
  covers(abs: string): boolean {
    for (let d = abs, up = path.dirname(d); ; d = up, up = path.dirname(up)) {
      if (this.members.has(d)) return true;
      if (up === d) return false;
    }
  }
}

// What another uid owns at or under `abs`, apart from the folders in `skip` and what they hold: each outermost such entry,
// named whole (chown -R) when no skipped folder is under it, otherwise alone (chown, so what the skipped folder holds stays
// as it is), with what it holds looked at in turn; a folder this uid owns, with what it holds looked at too. In name order;
// lstat only, never through a link. Each entry is checked against `skip` by set lookups (R2-10).
async function foreignOutside(abs: string, uid: number, skip: PathIndex): Promise<Owned[]> {
  if (skip.has(abs)) return [];
  const st = await lstat(abs).catch(() => null);
  if (st === null) return [];
  const holdsSkipped = skip.holds(abs);
  if (st.uid !== uid && !holdsSkipped) return [{ path: abs, uid: st.uid }];
  const found: Owned[] = st.uid !== uid ? [{ path: abs, uid: st.uid, alone: true }] : [];
  // Codex A2-10: a folder this uid owns is looked into too, skipped folders or not: another uid's entry in it is named
  if (!st.isDirectory()) return found;
  for (const name of (await readdir(abs).catch(() => [] as string[])).sort()) {
    if (isClaimEntry(abs, name)) continue; // the checkout claim is judged by withApplyLock, never named in a chown (A1-2)
    found.push(...(await foreignOutside(path.join(abs, name), uid, skip)));
  }
  return found;
}

// The folders the apply created for this repo's pending transaction, outermost first: the per-user record's `folders`. When
// that record can't be read (the per-user folder is another user's, so it isn't readable), every folder on the way to each
// path the journal's `pending` lists stands in for them: a run under sudo made the ones it created root's, and the caller
// names only those another user owns. Reads only; anything unreadable gives none.
async function createdFolders(root: string, realRoot: string, env: NodeJS.ProcessEnv, recordReadable: boolean): Promise<string[]> {
  const outermostFirst = (rels: Iterable<string>) => [...new Set(rels)].sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  // A1-3: a per-user folder inside the checkout is never read; the journal's paths stand in for its record
  if (recordReadable && (await assertStateDirOutside(realRoot, env).then(() => true, () => false))) {
    try {
      return outermostFirst((await readRecords(userStateDir(env), env)).get(realRoot)?.folders ?? []);
    } catch {
      return [];
    }
  }
  try {
    for (const rel of ['.izzy-ds', JOURNAL_PATH]) {
      const st = await lstat(path.join(realRoot, ...rel.split('/')));
      if (st.isSymbolicLink()) return [];
    }
    const pending = (await loadJournal(root)).pending;
    if (pending === null) return [];
    return outermostFirst(Object.keys(pending.backups).flatMap((p) => p.split('/').slice(0, -1).map((_, i, segs) => segs.slice(0, i + 1).join('/'))));
  } catch {
    return [];
  }
}

// Round 3, row 2: `.izzy-ds` must be a real folder (or absent) before its journal is read or a record dropped: through a
// link, the journal read is another folder's, and the transaction would look like it had none.
async function assertStateFolderReal(root: string): Promise<void> {
  const realRoot = await resolveInside(root, '.');
  const abs = path.join(realRoot, '.izzy-ds');
  const st = await lstat(abs).catch(() => null);
  if (st === null || st.isDirectory()) return;
  const what = st.isSymbolicLink() ? `a link to ${await realpath(abs).catch(() => 'nowhere (it dangles)')}` : 'not a folder';
  throw new PlanError('ownership', `.izzy-ds is ${what}; restore the folder, then run ${cli()} apply --rollback`);
}

// Round 4, row 1: every state file izzy-ds reads under `.izzy-ds` (the journal, the manifest, plan.json, plan.diff, the
// staging copies) must be a regular file or absent before it is read: through a link, the file read is another one, and
// the transaction would look like it had no pending, or another plan.
async function assertRegularStateFile(root: string, rel: string): Promise<void> {
  const abs = path.join(await resolveInside(root, '.'), ...rel.split('/'));
  const st = await lstat(abs).catch(() => null);
  if (st === null || st.isFile()) return;
  const what = st.isSymbolicLink() ? `a link to ${await realpath(abs).catch(() => 'nowhere (it dangles)')}` : 'not a regular file';
  const failure = `${rel} is ${what}; restore it, then run ${cli()} apply --rollback`;
  if (rel !== MANIFEST_PATH) throw new PlanError('ownership', failure);
  // the manifest's own bytes may be nowhere the team can find them: without the file, --rollback finishes. It names a copy
  // from before only where the stopped apply staged one: a first init had no manifest to copy
  const id = (await loadJournal(root).catch(() => null))?.pending?.id;
  const staged = id !== undefined && (await lstat(path.join(await resolveInside(root, '.'), ...manifestCopy(id).split('/'))).catch(() => null))?.isFile() === true;
  const named = staged ? ', which names the copy from before a stopped apply' : '';
  throw new PlanError('ownership', withHint(failure, `if you can't restore it, remove it and run the same command${named}`));
}
async function assertStateFilesReal(root: string): Promise<void> {
  await assertStateFolderReal(root);
  for (const rel of [JOURNAL_PATH, MANIFEST_PATH, PLAN_PATH, PLAN_DIFF_PATH]) await assertRegularStateFile(root, rel);
}

const stagingExists = async (root: string, id: string): Promise<boolean> =>
  (await lstat(path.join(await resolveInside(root, '.'), ...stagingDir(id).split('/'))).catch(() => null)) !== null;

// ---- staging --------------------------------------------------------------------------------------------------------

// `.izzy-ds`, `.izzy-ds/staging` and `.izzy-ds/staging/<hex>` must each be a real folder or absent, never a symlink: a
// copy then lands only in izzy-ds's own folder, and the clean-up's recursive delete can't follow a link out of it.
async function assertStagingReal(root: string, id: string): Promise<void> {
  const realRoot = await resolveInside(root, '.');
  const segments = stagingDir(id).split('/');
  for (let i = 1; i <= segments.length; i++) {
    const rel = segments.slice(0, i).join('/');
    let st: Stats;
    try {
      st = await lstat(path.join(realRoot, ...segments.slice(0, i)));
    } catch (e) {
      if (isMissing(e)) return;
      throw e;
    }
    if (st.isSymbolicLink()) throw new PlanError('invalid', `${rel} is a symlink; izzy-ds keeps its staging copies only in a real folder: remove the link, then re-run`);
    // round 10: a way out that works after a stop too (the copies it held are gone; --rollback then keeps each file it can't restore, and lists it)
    if (!st.isDirectory()) throw new PlanError('invalid', `${rel} is not a folder; izzy-ds keeps its staging copies only in a real folder: remove it, then re-run`);
  }
}

// Deletes `.izzy-ds/staging/<hex>` (the WRITE_ALLOWLIST waiver): only after assertStagingReal, at the path resolveInside
// gives, so it is the real folder under the repo's own `.izzy-ds`.
async function removeStagingDir(root: string, id: string): Promise<void> {
  await assertStagingReal(root, id);
  await rm(await resolveInside(root, stagingDir(id)), { recursive: true, force: true });
}

// The copy of `p` in staging, written only where no link redirects it (the folders under `<hex>` are izzy-ds's own). Round
// 14, row 7: a copy keeps the mode of the file it copies (`mode`), whatever the umask; owner.json, which holds paths and
// uids and no team content, is 0644 and its folders 0755 (stateModes). Round 15, row 5: the file's mode is set before it is
// renamed into place (writeFileSafe's `mode`), so it never has another one, the manifest's copy included.
async function writeCopy(root: string, id: string, p: string, data: Bytes, mode?: number | 'state', temp?: string): Promise<string> {
  const copy = backupPath(id, p);
  await assertStagingReal(root, id);
  const realRoot = await resolveInside(root, '.');
  let dir = realRoot;
  for (const segment of copy.split('/').slice(0, -1)) {
    dir = path.join(dir, segment);
    try {
      if ((await lstat(dir)).isSymbolicLink()) throw new PlanError('invalid', `${copy}: a folder on its path is a symlink; izzy-ds writes staging copies only in real folders`);
    } catch (e) {
      if (isMissing(e)) break;
      throw e;
    }
  }
  const bits = process.platform === 'win32' ? undefined : mode === 'state' ? 0o644 : mode;
  await writeFileSafe(root, copy, data, { ...(bits === undefined ? {} : { mode: bits }), ...(temp === undefined ? {} : { temp }) });
  if (mode === 'state') await stateModes(root, copy);
  await ownPathLikeFolder(root, copy); // round 13, row 5: and the folders it made on the way
  return copy;
}

// Round 16: staging's copy of the steps, `.izzy-ds/staging/<hex>/.izzy-ds/transaction.json`, written at begin before any step
// (0644 before its rename, as owner.json): what the per-user record holds of the transaction that a rollback needs (each
// path's copy, its digest at plan time, every state the apply leaves it in, its mode, the manifest's digest, the folders the
// apply creates, the kit files), so `izzy-ds apply --rollback --adopt` can take over a transaction whose record is lost or out
// of reach, and roll it back by --rollback's rules. It names its own digest; anything else there vouches for nothing.
const stepsFile = (id: string) => backupPath(id, '.izzy-ds/transaction.json');
const stepsSchema = z.strictObject({
  version: z.literal(1),
  id: digestSchema,
  startedAt: z.string(),
  backups: z.record(repoPathSchema, z.string().nullable()),
  base: z.record(repoPathSchema, digestSchema.nullable()),
  manifest: digestSchema.nullable(),
  folders: z.array(repoPathSchema),
  kit: z.array(z.string()),
  journal: digestSchema.nullable(),
  results: z.record(z.string(), z.array(digestSchema.nullable())),
  byStep: z.record(z.string(), z.array(z.tuple([z.number().int().nonnegative(), digestSchema.nullable()]))).optional(),
  runs: z.array(z.number().int().nonnegative()).optional(),
  modes: z.record(z.string(), z.number().int().min(0).max(0o777)),
  reads: z.array(repoPathSchema).optional(),
  // Issue #224: the folder each path led to when the transaction began ('.' for the root), for a path that ran through a
  // linked folder. `--adopt` keeps each of them, and any path a link is on now: a copy without the field has no such path, or is
  // from a build before it (placeCheck)
  places: z.record(repoPathSchema, z.string().refine((d) => d === '.' || (isRepoPath(d) && !isStatePath(d)))).optional(),
});
const stepsJson = (r: PendingRecord) =>
  prettyJson({
    version: 1,
    id: r.id,
    startedAt: r.startedAt,
    backups: r.backups,
    base: r.base,
    manifest: r.manifest ?? null,
    folders: r.folders ?? [],
    kit: r.kit ?? [],
    journal: r.journal ?? null,
    results: r.results ?? {},
    ...(r.byStep === undefined ? {} : { byStep: r.byStep }),
    ...(r.runs === undefined ? {} : { runs: r.runs }),
    modes: r.modes ?? {},
    ...(r.reads === undefined ? {} : { reads: r.reads }),
    ...(r.places === undefined ? {} : { places: r.places }),
  });
// Writes staging's copy of the steps for `r` (at begin, and round 17, row 4, whenever results are recorded): 0644 on its
// temp file before the rename, under the temp name derived for it, never through a link (writeCopy).
const writeSteps = (root: string, r: PendingRecord) =>
  writeCopy(root, r.id, '.izzy-ds/transaction.json', bytes(stepsJson(r)), 'state', tempNameFor(r.id, 'file', stepsFile(r.id)));
// Codex A2-14: a step's checkpoint. Steps run in order, so what is done is a prefix of the plan's steps: after each step,
// staging's progress file holds how many are done (one small write), not the journal, whose rewrite with every backup
// mapping made a many-file sync quadratic. The journal is written at begin and at the end; its `done` (a build before this
// fix, or a test) still counts. A resume reads the file under readSteps' checks (a real folder, a regular file of this
// uid's, in a staging folder no other uid could have written), and a rollback never needs it: it restores from the copies.
const progressFile = (id: string) => backupPath(id, '.izzy-ds/progress.json');
// Codex re-check 4, T2-2: version 2 also names the step being written (`writing`: set right before a file step's write
// and before the commit's manifest save) and the steps checkpointed without a write of the apply's (`skipped`: a file step
// whose target already held its result, which the stopped run hadn't written). Version 1 (a build before) counted the
// step after those done as begun.
const progressSchema = z.union([
  z.strictObject({ version: z.literal(1), id: digestSchema, done: z.number().int().nonnegative() }),
  z.strictObject({
    version: z.literal(2),
    id: digestSchema,
    done: z.number().int().nonnegative(),
    writing: z.number().int().nonnegative().optional(),
    skipped: z.array(z.number().int().nonnegative()).optional(),
    root: z.string().optional(), // issue #24 (U1-6): the private copy's checkout (its real path)
  }),
]);
interface Checkpoint {
  done: number; // every step below it is done (they run in order)
  writing: number | null; // the step whose write is under way, or null
  skipped: number[]; // done steps the apply checkpointed without writing
}
const checkpointText = (id: string, cp: Checkpoint, realRoot?: string) =>
  `${JSON.stringify({ version: 2, id, done: cp.done, ...(cp.writing === null ? {} : { writing: cp.writing }), ...(cp.skipped.length === 0 ? {} : { skipped: cp.skipped }), ...(realRoot === undefined ? {} : { root: realRoot }) })}\n`;
// Codex re-check 4, T1-2: the checkpoint is kept where only this user can write it, in the per-user folder (0600,
// checkUserStateFile's rules), one file per transaction, removed before its record is dropped: the rollback's evidence
// holds whatever becomes of the staging folder (deleted, a link, writable by another uid as in a shared checkout).
// Staging's progress.json gets the same checkpoint, for --adopt, which has no private copy (and reads staging's under
// readSteps' rules).
// Issue #24 (U1-6): one per checkout and transaction. A plan's digest names no checkout, so two checkouts sharing the
// per-user folder can apply plans with one digest: the name carries a hash of the checkout's real path besides the
// digest, and the file names that path (`root`), which a read requires, so neither checkout reads or drops the other's.
const privateCheckpoint = async (root: string, id: string) => {
  const realRoot = await realpath(root);
  return { realRoot, name: `progress-${id.slice('sha256:'.length)}-${createHash('sha256').update(realRoot).digest('hex').slice(0, 16)}.json` };
};
async function writeProgress(root: string, id: string, cp: Checkpoint, env: NodeJS.ProcessEnv): Promise<void> {
  // under its own lock, staged in the lock folder (as the record is): a run killed mid-write leaves its temp file there,
  // and the next taker of the lock (the next write, or dropPrivateCheckpoint) sweeps it
  // Only a write mark goes there (steps run in order, so a mark says every step before it is done; a done count after a
  // step adds nothing a rollback needs: the next mark, or the commit's, says it)
  if (cp.writing !== null) {
    const { realRoot, name } = await privateCheckpoint(root, id);
    await withUserStateLock(await ensureUserStateDir(env), name, (lockDir) => writeUserStateFile(name, checkpointText(id, cp, realRoot), env, undefined, lockDir));
  }
  await writeCopy(root, id, '.izzy-ds/progress.json', bytes(checkpointText(id, cp)), 'state', tempNameFor(id, 'file', progressFile(id)));
}
const checkpointOf = (json: unknown, id: string, steps: number, realRoot?: string): Checkpoint | null => {
  const parsed = progressSchema.safeParse(json);
  if (!parsed.success || parsed.data.id !== id || parsed.data.done > steps) return null;
  if (realRoot !== undefined && (parsed.data.version !== 2 || parsed.data.root !== realRoot)) return null; // U1-6: this checkout's
  const cp = parsed.data;
  return cp.version === 1 ? { done: cp.done, writing: cp.done, skipped: [] } : { done: cp.done, writing: cp.writing ?? null, skipped: cp.skipped ?? [] };
};
// The private copy, or null when there is none (or it isn't one izzy-ds wrote: checkUserStateFile refuses it, then).
async function readPrivateCheckpoint(root: string, id: string, steps: number, env: NodeJS.ProcessEnv): Promise<Checkpoint | null> {
  const dir = await userStateDirIfAny(env).catch(() => null);
  if (dir === null || dir === undefined) return null;
  const own = await privateCheckpoint(root, id).catch(() => null);
  if (own === null) return null;
  const file = path.join(dir, own.name);
  if ((await checkUserStateFile(file, undefined, undefined, env).catch(() => 'absent')) === 'absent') return null;
  try {
    return checkpointOf(JSON.parse(await readTextSafe(dir, own.name)), id, steps, own.realRoot);
  } catch {
    return null;
  }
}
async function dropPrivateCheckpoint(root: string, id: string, env: NodeJS.ProcessEnv): Promise<void> {
  const dir = await userStateDirIfAny(env).catch(() => null);
  if (dir === null || dir === undefined) return;
  const { name } = await privateCheckpoint(root, id);
  // always under its lock, even with no file left: taking it sweeps what a run killed in a write (or in this drop) left
  // (its temp file, its lock's temp folders); it runs before the record is dropped, so a stop here is finished by the
  // next run, which drops it again
  await withUserStateLock(dir, name, async () => {
    if ((await lstat(path.join(dir, name)).catch(() => null))?.isFile()) await removeFileSafe(dir, name);
  });
}
// The checkpoint staging holds for `id`, or null when there is none it can trust (absent, not a regular file of this
// uid's, in a staging folder another uid could have written, another digest's). Version 1 reads as its own rule did: the
// step after those done counted as begun.
// With a per-user copy (the last write mark), the two are merged: the done count is the larger one, the skipped steps
// both lists', and the step being written the per-user copy's while it isn't below that count.
async function readCheckpoint(root: string, id: string, steps: number, env: NodeJS.ProcessEnv): Promise<Checkpoint | null> {
  const own = await readPrivateCheckpoint(root, id, steps, env);
  const staged = await readStagedCheckpoint(root, id, steps);
  if (own === null || staged === null) return own ?? staged;
  const done = Math.max(own.done, staged.done);
  const writing = own.writing !== null && own.writing >= done ? own.writing : staged.writing !== null && staged.writing >= done ? staged.writing : null;
  return { done, writing, skipped: [...new Set([...own.skipped, ...staged.skipped])] };
}
async function readStagedCheckpoint(root: string, id: string, steps: number): Promise<Checkpoint | null> {
  try {
    await assertStagingReal(root, id);
    if ((await stagingUnsafe(root, id)) !== null) return null;
    const st = await lstat(path.join(await resolveInside(root, '.'), ...progressFile(id).split('/')));
    const uid = process.getuid?.();
    if (!st.isFile() || (process.platform !== 'win32' && uid !== undefined && uid !== 0 && st.uid !== uid)) return null;
    return checkpointOf(JSON.parse(await readTextSafe(root, progressFile(id))), id, steps);
  } catch {
    return null;
  }
}
async function readProgress(root: string, id: string, steps: number, env: NodeJS.ProcessEnv): Promise<number> {
  return (await readCheckpoint(root, id, steps, env))?.done ?? 0;
}

// The record --adopt takes over from staging's copy of the steps, or null when there is none it can trust: absent, not a
// regular file, not JSON, another digest's, or naming a copy other than this transaction's own for a path.
async function readSteps(root: string, id: string): Promise<PendingRecord | null> {
  try {
    await assertStagingReal(root, id);
    const abs = path.join(await resolveInside(root, '.'), ...stepsFile(id).split('/'));
    if (!(await lstat(abs).catch(() => null))?.isFile()) return null;
    const json: unknown = JSON.parse(await readTextSafe(root, stepsFile(id)));
    const parsed = jsonValueProblem(json) === null ? stepsSchema.safeParse(json) : null;
    if (!parsed?.success || parsed.data.id !== id) return null;
    const t = parsed.data;
    const paths = Object.keys(t.backups).sort();
    if (!Object.entries(t.backups).every(([p, c]) => c === null || c === backupPath(id, p))) return null;
    if (prettyJson(Object.keys(t.base).sort()) !== prettyJson(paths)) return null;
    return { id, startedAt: t.startedAt, backups: t.backups, base: t.base, manifest: t.manifest, folders: t.folders, kit: t.kit, journal: t.journal, results: t.results, ...(t.byStep === undefined ? {} : { byStep: t.byStep }), ...(t.runs === undefined ? {} : { runs: t.runs }), modes: t.modes, ...(t.places === undefined ? {} : { places: t.places }), adopted: true };
  } catch {
    return null;
  }
}

// Round 17, row 5: why another uid could have written staging's copy of the steps, or null when none could. The staging
// folder, the transaction's `<hex>` folder, its `.izzy-ds` and transaction.json must each be this uid's own, never a link, and
// not writable by its group or by every uid unless sticky (izzy-ds makes them 0755 and 0644, round 14, row 7). Such a folder
// is listed, never adopted; no way out offers a chown that would make it adoptable. Reads only (lstat).
async function stagingUnsafe(root: string, id: string): Promise<string | null> {
  const uid = process.getuid?.();
  if (uid === undefined || process.platform === 'win32') return null;
  const realRoot = await resolveInside(root, '.');
  // round 18 (finding 5): root's writes in a checkout another uid owns get that uid (ownLikeFolder), so for root the
  // checkout's owner counts as its own, where `.izzy-ds` is that owner's too; links and folders others can write still don't
  const yours = new Set([uid]);
  if (uid === 0) {
    const [top, state] = await Promise.all([lstat(realRoot).catch(() => null), lstat(path.join(realRoot, '.izzy-ds')).catch(() => null)]);
    if (top !== null && state !== null && state.isDirectory() && state.uid === top.uid) yours.add(top.uid);
  }
  for (const rel of [STAGING_ROOT, stagingDir(id), backupPath(id, '.izzy-ds'), stepsFile(id)]) {
    const st = await lstat(path.join(realRoot, ...rel.split('/'))).catch(() => null);
    if (st === null) continue;
    if (st.isSymbolicLink()) return `${rel} is a link`;
    if (!yours.has(st.uid)) return `${rel} belongs to uid ${st.uid}`;
    if ((st.mode & 0o022) !== 0 && !(st.isDirectory() && (st.mode & 0o1000) !== 0)) {
      return `${rel} can be written by ${(st.mode & 0o002) !== 0 ? 'any uid' : 'its group'}${st.isDirectory() ? " and isn't sticky" : ''}`;
    }
  }
  return null;
}
// Round 17, row 4: the owner's own rollback, from its record, also counts the states staging's copy of the steps lists for a
// path the record lists, when that copy is izzy-ds's own (readSteps), in a folder no other uid could have written, and of
// this transaction (its backups the record's): a stop between recordResults' two writes leaves the copy one state ahead of
// the record, and that state is the apply's own.
async function stepsResults(root: string, record: PendingRecord): Promise<PendingRecord> {
  if (record.adopted === true || record.results === undefined) return record;
  if ((await stagingHeld(root, record)) !== 'held') return record; // S2-1: never another folder's copy of the steps
  if ((await stagingUnsafe(root, record.id).catch(() => 'unknown')) !== null) return record;
  const steps = await readSteps(root, record.id);
  if (steps === null || prettyJson(steps.backups) !== prettyJson(record.backups)) return record;
  const results = { ...record.results };
  let more = false;
  for (const [p, states] of Object.entries(record.results)) {
    const ahead = (steps.results?.[p] ?? []).filter((d) => !states.includes(d));
    if (ahead.length > 0) {
      results[p] = [...states, ...ahead];
      more = true;
    }
  }
  // S1-6; Codex re-check 4, T1-6, T2-5, T3-8, T4-4: a step's states one write ahead too (recordResults writes the copy
  // first), for every path the record tracks (`results`' keys), whether or not the record has a byStep key for it yet: a
  // lockfile only an install touched gets its first one from that install
  let byStep = record.byStep;
  if (byStep !== undefined && steps.byStep !== undefined) {
    const merged = { ...byStep };
    for (const [p, staged] of Object.entries(steps.byStep)) {
      if (!Object.hasOwn(record.results, p)) continue;
      const states = merged[p] ?? [];
      // issue #23: staging's copy is written first, so it is the record's list with what came after: taken as it is, its
      // order (each step's latest state last) kept; otherwise only its states the record lacks are added
      if (staged.length > states.length && states.every(([j, e], k) => staged[k]![0] === j && staged[k]![1] === e)) {
        merged[p] = staged;
        more = true;
        continue;
      }
      const ahead = staged.filter(([i, d]) => !states.some(([j, e]) => j === i && e === d));
      if (ahead.length > 0) {
        merged[p] = [...states, ...ahead];
        more = true;
      }
    }
    byStep = merged;
  }
  return more ? { ...record, results, ...(byStep === undefined ? {} : { byStep }) } : record;
}

// Round 14, row 7: `abs` given `mode` (permission bits) when it is this user's and has other bits: one chmod, only then.
async function modeOf(abs: string, mode: number): Promise<void> {
  const st = await lstat(abs).catch(() => null);
  if (st === null || st.isSymbolicLink() || st.uid !== process.getuid?.()) return;
  if ((st.mode & 0o777) !== mode) await chmod(abs, mode);
}
// Round 14, row 7: each folder on a state file's way from `.izzy-ds` (the journal's, owner.json's) 0755, whatever the umask,
// so another uid can read whose transaction it is (a root run under umask 077 left them unreadable). The file itself is
// written 0644 (round 15, row 5: its mode set before it is renamed into place, so there is no moment it is 0600).
async function stateModes(root: string, rel: string): Promise<void> {
  if (process.platform === 'win32') return;
  const realRoot = await resolveInside(root, '.');
  const segments = rel.split('/');
  for (let i = 1; i < segments.length; i++) await modeOf(path.join(realRoot, ...segments.slice(0, i)), 0o755);
}
// Every journal save: under the temp name derived for the transaction `id`, 0644 before it is renamed into place, then its
// folder's mode and, as root, the owner. `first`: the commit's own last check (issue #223, manifestStill); the journal's comes
// after it, since a journal changed between the two would be overwritten, and a manifest is only kept as it is.
// Issue #234: a merge or a checkout can put another journal there while an apply runs, with entries of the team's. So the
// journal is replaced (or deleted, endPending, finishRemove) only while the file holds the very bytes this process last read or
// wrote (`was`), asked inside the write, right before the rename; anything else is JournalChanged, and stays as it is.
// Unlike the manifest, the journal is never put back from a copy: a run after a stop reads the one there and changes only
// `pending`, or adds its own entry, so whatever that journal holds is kept, and the record needs no list of its states.
// Open: a writer that ignores the checkout lock, between this comparison and the rename; and a journal of the same bytes.
async function writeJournal(root: string, journal: Journal, id: string, was: JournalOnDisk, first?: () => Promise<void>): Promise<JournalOnDisk> {
  const digest = sha256(journalText(journal));
  await journalAFile(root); // before the write, which has its own refusal for a link
  const compared = async () => {
    await first?.();
    await journalStill(root, was)();
    was.tried = digest;
  };
  await saveJournal(root, journal, compared, tempNameFor(id, 'file', JOURNAL_PATH), process.platform === 'win32' ? undefined : 0o644);
  await stateModes(root, JOURNAL_PATH);
  await ownLikeFolder(root, JOURNAL_PATH);
  return { journal, digest };
}
class JournalChanged extends Error {
  constructor() {
    super(`${JOURNAL_PATH} changed since izzy-ds last read or wrote it`);
  }
}
// The path itself, never through a link put there meanwhile (as manifestBytes).
async function journalAFile(root: string): Promise<void> {
  const leaf = await lstat(path.join(await resolveInside(root, '.'), ...JOURNAL_PATH.split('/'))).catch(() => null);
  if (leaf !== null && !leaf.isFile()) throw new JournalChanged();
}
const journalStill = (root: string, was: JournalOnDisk) => async (): Promise<void> => {
  await journalAFile(root);
  const now = digestOf(await readOrNull(root, JOURNAL_PATH));
  if (now !== was.digest && (was.tried === undefined || now !== was.tried)) throw new JournalChanged();
};
// The journal's `pending` as `edit` makes it (null: ended; a journal this transaction created goes with it, round 2, M-1),
// while the journal names this transaction; one that doesn't is never written. In the process that applied, a journal
// changed since is JournalChanged. After a stop the one there is read again and decided again, so one --rollback finishes;
// `unsettled`: it changed at each of TRIES tries, or can't be read any more, and is left as it is. `changed`: something else
// changed it, by what this run saw or, on a rollback's first look, by the digest recorded when the transaction began.
const TRIES = 5;
interface PendingEdit {
  disk: JournalOnDisk;
  changed: boolean;
  unsettled?: true;
  removed?: true; // this run deleted it: the apply had made it, and it held only its `pending`
}
async function endPending(root: string, record: PendingRecord, was: JournalOnDisk, edit: (p: PendingTransaction) => PendingTransaction | null, afterStop: boolean): Promise<PendingEdit> {
  let disk = was;
  let changed = false;
  for (let n = 1; ; n++) {
    const { journal } = disk;
    if (!isOwnPending(journal.pending, record)) {
      // one that holds nothing, where there was none, is no team's journal: left there, and not worth a word
      const empty = record.journal === null && journal.pending === null && journal.entries.length === 0;
      const moved = record.journal === undefined ? changed : disk.digest !== record.journal && !empty;
      return { disk, changed: moved };
    }
    const pending = edit(journal.pending);
    try {
      if (pending === null && record.journal === null && journal.entries.length === 0) {
        await journalAFile(root); // as in writeJournal
        await removeFileSafe(root, JOURNAL_PATH, { beforeUnlink: journalStill(root, disk) });
        return { disk: { journal: { ...journal, pending }, digest: null }, changed, removed: true };
      }
      return { disk: await writeJournal(root, { ...journal, pending }, record.id, disk), changed };
    } catch (e) {
      if (!(e instanceof JournalChanged) || !afterStop) throw e;
      const now = n === TRIES ? null : await readJournal(root).catch(() => null);
      if (now === null) return { disk, changed: true, unsettled: true };
      disk = now;
      changed = true;
    }
  }
}
// The changed journal in a rollback's kept list (keptLine prints it as it stands here).
const journalKept = (id: string, edit: PendingEdit): Kept => ({
  path: JOURNAL_PATH,
  why:
    edit.unsettled === true
      ? withHint(`it changed again and again while izzy-ds was rolling the apply back, or can't be read, so izzy-ds left it as it is`, `if it still names the apply ${id} as pending, run ${cli()} apply --rollback --adopt`)
      : edit.disk.digest === null
        ? `it is gone since the apply began, removed ${SOMETHING_ELSE}; izzy-ds made no new one`
        : `it changed since the apply began, ${SOMETHING_ELSE}; izzy-ds kept it, and took out only this apply's own pending mark, if it was there`,
  copy: null,
});
const withJournal = (kept: readonly Kept[], item: Kept): Kept[] => [...kept.filter((k) => k.path !== JOURNAL_PATH), item];

// The staged copies of a pending transaction, each checked against the digest recorded per user before anything is
// written. The two uses differ:
// - resumeCopies (round 11, row 1): strict. Every journaled path (and the manifest, resumeManifest) needs its copy,
//   present and holding the recorded digest: a resume writes over the files, and a failure after that could no longer
//   undo it. It refuses before any write, naming only `izzy-ds apply --rollback`, which finishes.
// - rollbackCopies (round 12, row 2): never refuses over a copy. Each path gets its bytes from before the apply (null:
//   absent when the apply began) or the reason its copy can't be used, and `restore` decides from the file first: one that
//   holds its version from before the apply needs nothing, a team's version is a conflict, and one the apply changed that
//   has no usable copy is kept as it is, listed with the reason.
type Copy = { bytes: Bytes | null } | { missing: string };
const COPY_GONE = 'its copy from before the apply is gone';
const COPY_CHANGED = 'its copy from before the apply changed';
const COPY_UNREADABLE = "its copy from before the apply can't be read";
const NO_COPY = 'izzy-ds made no copy of it before the apply';
const noCopy = (copy: string | null, p: string) =>
  copy === null ? `izzy-ds has no copy of ${p} from before the apply` : `${copy} doesn't hold the copy izzy-ds made of ${p} before applying`;
const cannotResume = (copy: string | null, p: string) =>
  new PlanError('tampered', `${noCopy(copy, p)}; izzy-ds resumes an apply only while it can still undo it, so it changed nothing; run ${cli()} apply --rollback`);
async function resumeCopies(root: string, record: PendingRecord): Promise<Map<string, Bytes | null>> {
  await assertStagingReal(root, record.id);
  if ((await stagingHeld(root, record)) === 'other') throw new PlanError('tampered', `${stagingDir(record.id)}: ${NOT_ITS_STAGING}; izzy-ds resumes an apply only while it can still undo it, so it changed nothing; run ${cli()} apply --rollback`); // S2-1
  const copies = new Map<string, Bytes | null>();
  for (const [p, copy] of Object.entries(record.backups)) {
    const expected = Object.hasOwn(record.base, p) ? record.base[p] : undefined;
    if (copy === null) {
      if (expected !== null) throw cannotResume(null, p); // a null copy of a file that existed (a record izzy-ds never writes)
      copies.set(p, null);
      continue;
    }
    await assertRegularStateFile(root, copy); // a copy that is a link is never read through (round 4, row 1)
    const data = await readOrNull(root, copy);
    if (data === null || sha256(data) !== expected) throw cannotResume(copy, p);
    copies.set(p, data);
  }
  return copies;
}
// A copy as izzy-ds staged it: a regular file holding `digest`, looked at with lstat and never read through a link.
async function copyState(root: string, copy: string, digest: string | null | undefined): Promise<Copy> {
  const st = await lstat(path.join(await resolveInside(root, '.'), ...copy.split('/'))).catch(() => null);
  if (st === null) return { missing: COPY_GONE };
  if (!st.isFile() || digest === null || digest === undefined) return { missing: COPY_CHANGED };
  const data = await readOrNull(root, copy).catch(() => undefined);
  if (data === undefined) return { missing: COPY_UNREADABLE };
  if (data === null) return { missing: COPY_GONE };
  return sha256(data) === digest ? { bytes: data } : { missing: COPY_CHANGED };
}
async function rollbackCopies(root: string, record: PendingRecord): Promise<Map<string, Copy>> {
  await assertStagingReal(root, record.id);
  const held = (await stagingHeld(root, record)) !== 'other';
  const copies = new Map<string, Copy>();
  for (const [p, copy] of Object.entries(record.backups)) {
    const expected = Object.hasOwn(record.base, p) ? record.base[p] : undefined;
    if (copy === null) copies.set(p, expected === null ? { bytes: null } : { missing: NO_COPY }); // O5: never taken for a created file
    else copies.set(p, held ? await copyState(root, copy, expected) : { missing: NOT_ITS_STAGING });
  }
  return copies;
}

// Codex re-check 3, S2-1 and S1-3, the one rule of whose staging folder is at `stagingDir(record.id)`: 'held' while it is the
// folder the record's begin made (record.staging, by identity), 'gone' when nothing is there, 'other' for anything else
// (a folder moved in, made again, a link, a file). Only a held folder is read from (its copies, its progress, its copy of the
// steps) or removed; another one there is left as it is, and may hold the only copies of another apply. A record stopped
// before it recorded `staging` (reservesStaging alone) holds only an empty folder; one from a build before (neither field)
// holds whatever folder is there, as it did.
async function stagingHeld(root: string, record: PendingRecord): Promise<'held' | 'gone' | 'other'> {
  const st = await lstat(path.join(await resolveInside(root, '.'), ...stagingDir(record.id).split('/')), { bigint: true }).catch(() => null);
  if (st === null) return 'gone';
  if (!st.isDirectory()) return 'other';
  if (record.staging !== undefined) return sameFolderId(folderIdOf(st), record.staging) ? 'held' : 'other';
  if (record.reservesStaging !== true) return 'held'; // a record from a build before
  // stopped before its identity was recorded: only an empty folder can be the one it made (nothing was written into it yet)
  const entries = await readdir(path.join(await resolveInside(root, '.'), ...stagingDir(record.id).split('/'))).catch(() => null);
  return entries !== null && entries.length === 0 ? 'held' : 'other';
}
const NOT_ITS_STAGING = "the staging folder isn't the one this apply made for its copies, so izzy-ds read nothing from it";

// The first folder on `p`'s path that is a symlink, as ` (through the symlink <folder>, which leads to <target>)`, or ''.
async function linkNote(root: string, p: string): Promise<string> {
  const realRoot = await resolveInside(root, '.');
  const segments = p.split('/').slice(0, -1);
  for (let i = 1; i <= segments.length; i++) {
    const abs = path.join(realRoot, ...segments.slice(0, i));
    const st = await lstat(abs).catch(() => null);
    if (st === null) return '';
    if (st.isSymbolicLink()) {
      const target = await realpath(abs).catch(() => 'nowhere (it dangles)');
      return ` (through the symlink ${segments.slice(0, i).join('/')}, which leads to ${target})`;
    }
  }
  return '';
}

// True when no folder on `rel` (a folder path) is a symlink and `rel` itself is a real folder.
async function realFolder(realRoot: string, rel: string): Promise<boolean> {
  const segments = rel === '.' ? [] : rel.split('/');
  for (let i = 1; i <= segments.length; i++) {
    const st = await lstat(path.join(realRoot, ...segments.slice(0, i))).catch(() => null);
    if (st === null || st.isSymbolicLink() || !st.isDirectory()) return false;
  }
  return true;
}

// The folders a set of paths need that don't exist yet, deepest first.
async function missingFolders(root: string, paths: readonly string[]): Promise<string[]> {
  const realRoot = await resolveInside(root, '.');
  const missing = new Set<string>();
  for (const p of paths) {
    const segments = p.split('/').slice(0, -1);
    for (let i = 1; i <= segments.length; i++) {
      const rel = segments.slice(0, i).join('/');
      if ((await lstat(path.join(realRoot, ...segments.slice(0, i))).catch(() => null)) === null) missing.add(rel);
    }
  }
  return [...missing].sort((a, b) => b.split('/').length - a.split('/').length || a.localeCompare(b));
}

// Where `p`'s folder is: its real repo path, NFC-normalised but never folded, and its device and inode when it exists
// (round 3, row 1: a sameness check never folds, so `do`+ZWNJ+`cs`, or `Docs` on a case-sensitive volume, is another
// folder). A folder that leads out of the repo throws UnsafePathError.
interface Place {
  dir: string;
  dev: string | null;
  ino: string | null;
  birth: string;
}
async function placeOf(root: string, p: string): Promise<Place> {
  return (await placeAt(root, p)).place;
}
// The same, with `at`: where `p`'s file itself is, as the disk spells its folder (a file system that keeps names as they are
// written opens a name only by that spelling), for a caller that then reads or writes there and not through the path again.
async function placeAt(root: string, p: string): Promise<{ place: Place; at: string }> {
  const slash = p.lastIndexOf('/');
  const realRoot = await resolveInside(root, '.');
  const abs = await resolveInside(root, slash === -1 ? '.' : p.slice(0, slash));
  const st = await lstat(abs, { bigint: true }).catch(() => null);
  const isDir = st?.isDirectory() === true;
  const dir = abs === realRoot ? '.' : toRepoPath(realRoot, abs);
  const place: Place = {
    dir: dir.normalize('NFC'),
    dev: isDir ? String(st!.dev) : null,
    ino: isDir ? String(st!.ino) : null,
    birth: isDir ? String(st!.birthtimeNs) : '0', // round 7, row 1
  };
  return { place, at: inDir(dir, p) };
}
// `p`'s file in the folder `dir` ('.' for the root).
const inDir = (dir: string, p: string): string => (dir === '.' ? p.slice(p.lastIndexOf('/') + 1) : `${dir}/${p.slice(p.lastIndexOf('/') + 1)}`);
// Where `p`'s file was when the transaction began, or undefined when the record doesn't say (an adopted one, with no link).
function placeBegan(record: PendingRecord, p: string): string | undefined {
  const linked = linkedPlace(record, p);
  if (linked !== undefined) return linked;
  return record.real !== undefined && Object.hasOwn(record.real, p) ? inDir(record.real[p]!.dir, p) : undefined;
}
// The same, for a path a link was on then: only the record says so, never a comparison of names.
const linkedPlace = (record: PendingRecord, p: string): string | undefined =>
  record.places !== undefined && Object.hasOwn(record.places, p) ? inDir(record.places[p]!, p) : undefined;

// A folder's lstat identity as the record keeps it: device, inode, link-ness, birth time ('0' where the file system has
// none; round 7, row 1), and, for one the apply makes, whether it was renamed into its name yet.
type SegmentId = { dev: string; ino: string; link: boolean; birth?: string; placed?: boolean };
// The lstat identity of each existing folder on `p`'s spelled folder path (round 4, row 3), never following a link.
async function segmentIds(root: string, p: string): Promise<Map<string, SegmentId>> {
  const realRoot = await resolveInside(root, '.');
  const out = new Map<string, SegmentId>();
  const segments = p.split('/').slice(0, -1);
  for (let i = 1; i <= segments.length; i++) {
    const rel = segments.slice(0, i).join('/');
    const st = await lstat(path.join(realRoot, ...segments.slice(0, i)), { bigint: true }).catch(() => null);
    if (st === null) break;
    out.set(rel, idOf(st));
    if (st.isSymbolicLink()) break; // what lies beyond a link is the link's target's
  }
  return out;
}

// Removes the debris a killed run leaves (review M-2): the apply's own temp files and temp folders, by the exact names
// tempNameFor derives from the record (round 7, row 4: never a pattern, so a team's `.izzy-tmp-*` entry stays), and,
// with `folders`, the empty folders the plan created that are provably the apply's own (round 6, row 3). Best effort,
// and never through a symlink. Below a folder that was a link when the apply began it looks in the recorded place (issue
// #232), which holds no link, wherever the link leads now (#224): the names and the identities say there what is the
// apply's. writeFileSafe's temps under `.izzy-ds` (the journal's, the manifest's, the staging copies') are sweepState's, in
// izzy-ds's own folder. `beforeFolders` runs right before the first of those folders goes (issue #256). Returns the plan's
// folders it removed itself, by their spelled paths.
async function removeDebris(root: string, record: PendingRecord, folders: boolean, beforeFolders: () => Promise<void> = async () => {}): Promise<string[]> {
  const removed: string[] = [];
  const realRoot = await resolveInside(root, '.');
  const places = folderPlaces(record);
  const placeFor = (rel: string) => places.get(rel) ?? rel;
  for (const p of Object.keys(record.backups)) {
    const temp = tempFileAt(record, p);
    if (!(await realFolder(realRoot, parentOf(temp)))) continue;
    if ((await lstat(path.join(realRoot, ...temp.split('/'))).catch(() => null))?.isFile()) await removeFileSafe(root, temp).catch(() => undefined);
  }
  for (const rel of record.folders ?? []) {
    const dir = parentOf(placeFor(rel));
    if (!(await realFolder(realRoot, dir))) continue;
    const temp = path.join(realRoot, ...within(dir, tempNameFor(record.id, 'dir', rel)).split('/'));
    // rmdir removes only an empty folder (the WRITE_ALLOWLIST waiver), never one reached through a symlink
    if ((await lstat(temp).catch(() => null))?.isDirectory()) await rmdir(temp).catch(() => undefined);
  }
  await beforeFolders();
  for (const rel of folders ? (record.folders ?? []) : []) {
    const dir = placeFor(rel);
    if (!(await realFolder(realRoot, dir))) continue;
    // only the folder the apply made, by its recorded identity (round 6, row 3): a folder put in its place, or one with no
    // record, stays, and foldersLeft lists it
    const st = await lstat(path.join(realRoot, ...dir.split('/')), { bigint: true }).catch(() => null);
    // 'unproven' (no birth time) too: rmdir removes only an empty folder, the bound round 8, row 3 sets for it
    // an adopted record holds no folder's identity: an empty one there is taken for the apply's (round 15, row 4), but not where
    // a link led when it began (issue #224): nothing says there whose the folder is
    const taken = record.adopted === true && !places.has(rel) && st?.isDirectory() === true;
    const ours = st !== null && (['same', 'proven', 'unproven'].includes(recordedMatch(record, rel, idOf(st))) || taken);
    if (!ours) continue;
    // rmdir removes only an empty folder (the WRITE_ALLOWLIST waiver): one something else was written to stays
    await rmdir(path.join(realRoot, ...dir.split('/'))).then(
      () => void removed.push(rel),
      () => undefined,
    );
  }
  return removed;
}
// Issue #256: saves, before removeDebris removes the folders the apply made below a link, that they are not placed. A rollback
// killed after its first rmdir would otherwise leave them recorded as placed, and the next one would take a folder this one
// removed for gone with a file (absentBelow). Killed after this save, a gone folder says nothing, and one still there is
// proven by its birth time, taken here as it is now (samePlaced lets it move back), and removed. Returns whether it saved any.
// Only folders that are about to go: empty, or holding others of them alone. With no birth time one that holds the team's file
// would read as never placed; so would one that can't be read, which is marked only where its birth time tells it apart.
// A file that went with a folder somebody moved keeps its line though the folder above is marked: its own is still recorded as
// placed (absentBelow). So the folder that one of `unsettled` is in, the paths this rollback kept or couldn't put back, isn't marked.
async function markGoing(root: string, record: PendingRecord, env: NodeJS.ProcessEnv, unsettled: readonly string[]): Promise<boolean> {
  const places = folderPlaces(record);
  const realRoot = await resolveInside(root, '.');
  const holding = new Set(unsettled.map((p) => parentOf(linkedPlace(record, p) ?? p)));
  const going = new Set<string>(); // by place: the deepest come first, so what a folder holds was looked at before it
  const marks: Record<string, SegmentId> = {};
  for (const rel of (record.folders ?? []).filter((r) => places.has(r))) {
    const dir = places.get(rel)!;
    if (holding.has(dir)) continue;
    const abs = path.join(realRoot, ...dir.split('/'));
    const now = await lstat(abs, { bigint: true }).then(idOf, () => null);
    const match = now === null ? null : recordedMatch(record, rel, now);
    if (now === null || !(match === 'same' || match === 'proven' || match === 'unproven')) continue;
    const entries = await readdir(abs).catch(() => null);
    if (entries === null ? !known(now.birth) : entries.length !== [...going].filter((d) => parentOf(d) === dir).length) continue;
    going.add(dir);
    if (match === 'same') marks[rel] = { ...now, placed: false };
  }
  if (Object.keys(marks).length === 0) return false;
  await recordFolders(root, record, env, marks);
  return true;
}
const parentOf = (rel: string): string => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '.');
const within = (dir: string, name: string): string => (dir === '.' ? name : `${dir}/${name}`);
// Where the apply's temporary file for `p` is: beside `p`'s file, in its place when a link was on its path (issue #232).
const tempFileAt = (record: PendingRecord, p: string): string => within(parentOf(linkedPlace(record, p) ?? p), tempNameFor(record.id, 'file', p));
// Whether izzy-ds may have written `p`, and so may have left its temporary file, or that of a folder made for it: a step left it
// in another state than it began in (a file step's planned one, or what a command did, which the rollback writes back). Not one
// the plan only read or recorded. A record from before byStep doesn't tell.
const mayWrite = (record: PendingRecord, p: string): boolean =>
  record.byStep === undefined || (Object.hasOwn(record.byStep, p) && record.byStep[p]!.some(([, d]) => d !== record.base[p]));
// Where each folder the plan needed below a link was to be made (issue #224), by its spelled path: below any link.
function folderPlaces(record: PendingRecord): Map<string, string> {
  const places = new Map<string, string>();
  for (const [p, dir] of Object.entries(record.places ?? {})) {
    const segments = p.split('/').slice(0, -1);
    for (let i = segments.length; i > 0 && madeByPlan(record, segments.slice(0, i).join('/')); i--) places.set(segments.slice(0, i).join('/'), levelIn(dir, segments.length - i));
  }
  return places;
}

// Where beginTransaction keeps the manifest's copy: a state path, so it can never be a backup key (review M-1).
const manifestCopy = (id: string) => backupPath(id, MANIFEST_PATH);

// The manifest's staged copy, checked against the digest recorded per user: null when there was no manifest; undefined for
// a record from before the manifest was staged. As the files' copies: a resume needs the copy itself (round 11, row 1); a
// rollback gets its state and decides from the manifest first (round 12, row 2).
async function resumeManifest(root: string, record: PendingRecord): Promise<void> {
  if (record.manifest === undefined || record.manifest === null) return;
  await assertRegularStateFile(root, manifestCopy(record.id));
  const data = await readOrNull(root, manifestCopy(record.id));
  if (data === null || sha256(data) !== record.manifest) throw cannotResume(manifestCopy(record.id), MANIFEST_PATH);
}
async function rollbackManifest(root: string, record: PendingRecord): Promise<Copy | undefined> {
  if (record.manifest === undefined) return undefined;
  if (record.manifest === null) return { bytes: null };
  if ((await stagingHeld(root, record)) === 'other') return { missing: NOT_ITS_STAGING }; // S2-1
  return copyState(root, manifestCopy(record.id), record.manifest);
}

// Every copy a rollback restores from, read once: what is decided from them (mayBeCommitted) and what is written are the same
// bytes, whatever happens to the folder in between.
interface Loaded {
  copies: Map<string, Copy>;
  manifest: Copy | undefined;
}
const loadCopies = async (root: string, record: PendingRecord): Promise<Loaded> => ({ copies: await rollbackCopies(root, record), manifest: await rollbackManifest(root, record) });

interface Restored {
  restored: string[];
  // in the process that applied (it saw every write): `<path>: <why>` for each path or folder it couldn't put back;
  // `izzy-ds apply --rollback` finishes them (round 10, row 1)
  left: string[];
  // after a stop: what the rollback left as it is and listed, and finished without (rounds 8 to 10)
  kept: Kept[];
}
// A path or folder a rollback after a stop left as it is: one the team changed since (`why` null, a conflict: round 8, row
// 2), or one it couldn't safely undo, with the reason (round 10, row 1). `copy`: its version from before the apply, kept
// in staging, or null (the apply had created it, round 9, row 5, or it is a folder).
interface Kept {
  path: string;
  why: string | null;
  copy: string | null;
  // round 12, rows 2 and 8: for a path with no usable copy, what became of it (gone, changed, or never made)
  note?: string;
  // issue #224: where its file was when the apply began, for a path kept because it is no longer there
  at?: string;
}
// Round 17, row 5: why an adopted record leaves a path it lists no state for.
const NOT_LISTED = "staging's copy of the steps lists no state the apply left it in";
// Codex A2-4: why a path the apply never wrote, changed while it ran, is left as it is.
const NEVER_WROTE = 'it changed while izzy-ds was applying the plan, and izzy-ds never wrote it, so the change is not the apply\'s: izzy-ds left it as it is';
// Issue #234: the same once the journal is known to have changed too: whether the apply wrote the path is then no evidence.
const REPLACED_SINCE = `it doesn't hold what this apply wrote, and ${JOURNAL_PATH} was replaced while the plan was applied (a checkout or a merge), so it may be a teammate's: izzy-ds left it as it is`;
const SOMETHING_ELSE = 'by something else (a merge or a checkout, for example)';
const MANIFEST_UNLISTED = 'the record of this apply, from an older izzy-ds, lists no state the apply left it in';
const MANIFEST_MOVED = `it changed while izzy-ds was rolling the apply back, ${SOMETHING_ELSE}`;
const MANIFEST_REPLACED = "it was replaced while izzy-ds was applying the plan, and holds nothing the apply wrote, so izzy-ds left it as it is";
// Every state the apply itself left `p` in (`results`), or undefined for a record from before round 8.
const resultsOf = (record: PendingRecord, p: string): (string | null)[] | undefined =>
  record.results !== undefined && Object.hasOwn(record.results, p) ? record.results[p] : undefined;
// Codex re-check 3, S2-2; re-check 4, T2-2 and T1-2: the one rule of which states of `p` are the apply's own, which the
// rollback (restore) asks: what `results` lists (the plan-time state, the manifest the apply saved), a run step's recorded
// state (`byStep` under an index `runs` lists: written to the per-user record once its command exited), and a file step's
// (or the commit's) planned state only where the checkpoint is evidence that the apply wrote it (`ev.wrote`): a planned
// result is never evidence of a write, so a file holding the bytes of a step that never began, or of one the apply
// checkpointed without writing, is someone else's. A record from before byStep lists every state in `results`, as it did.
// undefined: the record lists none for `p` (from before round 8).
interface Evidence {
  wrote: (i: number) => boolean;
  trusted: boolean; // false: the checkpoint is gone with the staging folder, or another uid could have written it
}
const ranStep = (record: PendingRecord, i: number) => record.runs?.includes(i) === true;
const ownStates = (record: PendingRecord, p: string, ev: Evidence): (string | null)[] | undefined => {
  const recorded = resultsOf(record, p);
  // issue #234: a committed remove deletes the manifest itself, so its absence is a state the remove left
  const listed = recorded !== undefined && p === MANIFEST_PATH && record.removing !== undefined ? [...recorded, null] : recorded;
  // a path `results` doesn't list is one the record lists nothing for (an adopted copy of the steps with it taken out)
  if (listed === undefined || record.byStep === undefined || !Object.hasOwn(record.byStep, p)) return listed;
  return [...listed, ...record.byStep[p]!.filter(([i]) => ranStep(record, i) || ev.wrote(i)).map(([, d]) => d)];
};
// The planned states of `p` that only an untrusted checkpoint keeps from counting (T1-2): a file holding one is kept and
// named, since izzy-ds can't tell whether the apply wrote it.
const unverifiedStates = (record: PendingRecord, p: string, ev: Evidence): (string | null)[] =>
  ev.trusted || record.byStep === undefined || !Object.hasOwn(record.byStep, p) ? [] : record.byStep[p]!.filter(([i]) => !ranStep(record, i) && !ev.wrote(i)).map(([, d]) => d);
// A read-only input (R4-7) the apply left as it was planned from: never written back, so its copy is never used; one a run step
// changed (a state its results list besides the base) is restored as any other path. The one rule of both the restore and what
// decides beforehand whether it has every copy it needs (mayBeCommitted).
const onlyRead = (record: PendingRecord, p: string, ev: Evidence): boolean =>
  record.reads?.includes(p) === true && (ownStates(record, p, ev) ?? []).every((d) => d === record.base[p]);
const UNVERIFIED = "izzy-ds can't tell whether the apply wrote it or someone else did (the checkpoint of the steps it began is gone with its staging folder, or another uid could have written it)";
// Codex re-check 4, T2-2 and T1-2: which steps the apply wrote, from the checkpoint in staging (readCheckpoint): a step
// below `done` that it didn't checkpoint as skipped, and the step `writing` names (stopped part way, or right after its
// write). The journal's `done` (a build before progress.json, or a test) counts its steps. With no checkpoint izzy-ds can
// trust (the staging folder gone or not the record's, another uid could have written it, a progress file not this uid's)
// no file step counts: a file holding a step's planned bytes is kept and named (UNVERIFIED), never deleted or restored
// over, since it may be the team's. A run step's recorded states count whatever the checkpoint (ownStates).
async function evidenceOf(root: string, record: PendingRecord, journal: Journal | null, env: NodeJS.ProcessEnv): Promise<Evidence> {
  const done = new Set(isOwnPending(journal?.pending, record) ? journal!.pending!.done : []);
  const untrusted: Evidence = { wrote: (i) => done.has(i), trusted: false };
  const counted = (cp: Checkpoint): Evidence => {
    const skipped = new Set(cp.skipped);
    return { wrote: (i) => done.has(i) || (i < cp.done && !skipped.has(i)) || i === cp.writing, trusted: true };
  };
  // the private copy (a shared checkout's) vouches whatever became of the staging folder
  if (record.adopted !== true) {
    const own = await readPrivateCheckpoint(root, record.id, Number.MAX_SAFE_INTEGER, env);
    if (own !== null) return counted(own);
  }
  if ((await stagingHeld(root, record)) !== 'held') return untrusted;
  if ((await stagingUnsafe(root, record.id).catch(() => 'unknown')) !== null) return untrusted;
  const uid = process.getuid?.();
  const progress = await lstat(path.join(await resolveInside(root, '.'), ...progressFile(record.id).split('/'))).catch(() => null);
  if (progress === null) return { wrote: (i) => done.has(i), trusted: true }; // no step began
  if (!progress.isFile() || (process.platform !== 'win32' && uid !== undefined && uid !== 0 && progress.uid !== uid)) return untrusted;
  // review 1 L01: an adopted record trusts staging's checkpoint alone. The private one is named by a real path, and the
  // checkout that wrote it may have been moved away and another moved into that path
  const cp = record.adopted === true ? await readStagedCheckpoint(root, record.id, Number.MAX_SAFE_INTEGER) : await readCheckpoint(root, record.id, Number.MAX_SAFE_INTEGER, env);
  return cp === null ? untrusted : counted(cp);
}

// Issue #224: whether a rollback asks for `p`'s place before it looks at `p`'s bytes. A path with no link is its own place: a file
// there that holds its version from before the apply needs nothing, whoever made its folder again (a checkout does; round 9,
// row 2), so its bytes come first, and its place only before a write or a delete. Through a link, then or now, the bytes may
// be another folder's, and say nothing of the file the apply changed.
const placeFirst = async (root: string, record: PendingRecord, p: string): Promise<boolean> => linkedPlace(record, p) !== undefined || (await symlinkOnPath(root, p).catch(() => true));

// Issue #246: what a file says that isn't there, below a link that is where it was, in a folder that wasn't there when the apply
// began. The apply writes a file only once every folder it made for it is marked placed, so all the levels it made are asked:
// - one is recorded and not marked placed, with none below it that is: the apply never reached the write, and nothing is said
//   (null). One above a placed one was marked by a rollback about to remove it (markGoing), and says nothing of the file: only
//   the placed ones are asked. One with no record was never made, and says the same as the first, unless a rollback was under way
//   before this run: that one may have removed it and forgotten it (forgetFolders), so it says nothing here;
// - else one placed is gone, or is another folder: the file may have gone with it, so the path is kept, with that reason;
// - else the file is simply absent, as it was before the apply ('as it was').
async function absentBelow(root: string, record: PendingRecord, p: string, at: string, resumed: boolean): Promise<{ why: string } | null | 'as it was'> {
  const realRoot = await resolveInside(root, '.');
  const levels = p.split('/').slice(0, -1);
  const placed: { rel: string; place: string }[] = [];
  let reached = true;
  for (let i = 1; i <= levels.length; i++) {
    const rel = levels.slice(0, i).join('/');
    if (!madeByPlan(record, rel)) continue;
    const was = recordOfFolder(record, rel);
    if (was === undefined && !resumed) return null;
    if (was === undefined) continue;
    reached = was.placed !== false;
    if (reached) placed.push({ rel, place: levelIn(parentOf(at), levels.length - i) });
  }
  if (!reached) return null;
  for (const { rel, place } of placed) {
    const now = await lstat(path.join(realRoot, ...place.split('/')), { bigint: true }).then(idOf, () => null);
    if (now === null) return { why: `its folder ${place} is gone` };
    if (recordedMatch(record, rel, now) !== 'same') return { why: notTheOne(record, rel) };
  }
  return 'as it was';
}
// Whether `a` and `b` are one folder below a link: one path, or two spellings of it (`foldsTo`) with the same place, which a disk
// that opens both as one gives a link spelled two ways (`.claude`, `.Claude`). A folder below the link that is spelled two ways
// has two places, and no step writes through the other's (targetRefusal).
const onePlace = (places: ReadonlyMap<string, string>, a: string, b: string): boolean => a === b || (foldsTo(a, b) && places.has(a) && places.get(a) === places.get(b));
// The record of the folder `rel`: its own, or that of its other spelling.
function recordOfFolder(record: PendingRecord, rel: string): SegmentId | undefined {
  const segments = record.segments ?? {};
  if (Object.hasOwn(segments, rel)) return segments[rel];
  const places = folderPlaces(record);
  return Object.entries(segments).find(([other]) => onePlace(places, other, rel))?.[1];
}

// Issue #224: whether `p` still leads to the folder it was in when the transaction began, without a look at `p` itself:
// `at` is where its file then is read, written and deleted, so a link moved after this check redirects nothing;
// `why` says what is another folder now, and the path is kept unread; null: nothing at `p` is the apply's. Either it is in a
// folder the plan needed that the apply has no record of placing, and foldersLeft lists that folder; or no file is there and the
// apply never wrote it (absentBelow, issue #246). `resumed`: the record was marked rolling back before this run began.
async function placeCheck(root: string, record: PendingRecord, p: string, resumed: boolean): Promise<{ at: string } | { why: string } | null> {
  const recorded = record.real !== undefined && Object.hasOwn(record.real, p) ? record.real[p] : undefined;
  const linked = linkedPlace(record, p);
  const link = await symlinkOnPath(root, p);

  // the place: the very folder a link led to then, by its exact spelling; for any other path, no link on it now
  const now = await placeAt(root, p).catch(async (e: unknown) => {
    const cut = await unresolvedLink(root, p);
    return { why: `it ${cut === null ? `can't be resolved (${messageOf(e)})` : throughUnresolved(cut)}${linked === undefined ? '' : `, and led to ${linked} when the apply began`}` };
  });
  if ('why' in now) return now;
  const { place, at } = now;
  // an adopted record holds no folder's identity (round 16), so where its path runs through a link nothing can be checked
  if (record.adopted === true && linked !== undefined) return { why: `it led to ${linked} through a linked folder when the apply began, and leads to ${at} now; without the apply's own record izzy-ds can't check that folder` };
  if (record.adopted === true && link) return { why: 'a folder on its path is a link' };
  if (linked !== undefined && at !== linked) return { why: `it now resolves to ${at}, not to ${linked}, where it was when the apply began` };
  if (linked === undefined && link) return { why: `it now resolves to ${at}, not to the folder it was in when the apply began` };

  // the identity of a folder that was there then (round 2, I-1; round 3, row 1); nothing is made again (round 10, row 1)
  if (recorded !== undefined && recorded.dev !== null) {
    if (place.dev === null) return { why: `its folder ${recorded.dir} is gone` };
    if (place.dir !== recorded.dir) return { why: `it now resolves to ${at}, not to the folder it was in when the apply began` };
    if (place.dev !== recorded.dev || place.ino !== recorded.ino) return { why: `its folder ${recorded.dir} isn't the one that was there when the apply began` };
  }

  if (linked !== undefined && recorded !== undefined && recorded.dev === null && !(await pathExists(path.join(await resolveInside(root, '.'), ...at.split('/'))))) {
    const absent = await absentBelow(root, record, p, at, resumed);
    if (absent !== 'as it was') return absent;
  }

  // the folders above a path whose folder wasn't there: each still the one recorded, by its identity whatever its spelling
  // (round 4, row 3; round 6, row 2). Below a link, only those the apply made have a record; they are looked at in the place
  const segments = recorded !== undefined && recorded.dev === null ? p.split('/').slice(0, -1) : [];
  for (let i = 1; i <= segments.length; i++) {
    const rel = segments.slice(0, i).join('/');
    const made = madeByPlan(record, rel);
    if (linked !== undefined && !made) continue;
    const folder = levelIn(at.split('/').slice(0, -1).join('/'), segments.length - i);
    const st = await lstat(path.join(await resolveInside(root, '.'), ...folder.split('/')), { bigint: true }).catch(() => null);
    if (st === null && linked !== undefined && record.segments?.[rel]?.placed === true) return { why: `its folder ${folder} is gone` };
    if (st === null) break; // nothing is below it
    const match = recordedMatch(record, rel, idOf(st));
    if (match === 'other') return { why: notTheOne(record, rel) };
    if (match === 'unplaced' || match === 'unproven') return { why: notPlaced(rel) };
    if (match === 'unrecorded' && made) return null;
  }

  if (record.kit?.includes(p) && !(await kitPathTrusted(root, p))) return { why: 'a symlinked folder leads this kit file elsewhere' };
  // the manifest is izzy-ds's own state file, under a `.izzy-ds` assertStagingReal found no link at
  if (p !== MANIFEST_PATH && isStatePath(at)) return { why: `it now resolves to ${at}, where izzy-ds restores nothing` };
  return { at };
}

// Issue #223: the manifest is one file that every plan of the repository changes, so a merge or a checkout can change it
// while an apply is stopped, or while it runs. The transaction never takes such a manifest in: adding its own entries to it
// would make the whole a state of its own, which a rollback then replaces with the copy from before the apply, and the
// merged entries are gone. So the manifest it reads (on a resume, before any step; at the commit, before the save) must be,
// whole, one it left (ownStates: the one it began with, the one it saved, what a run step left), and the one it replaces or
// journals over must be the one it read or saved (manifestStill). Whether `now` is such a state; a record that lists none
// (from before round 8) vouches for the one it began with alone.
async function manifestIsOwn(root: string, record: PendingRecord, journal: Journal, env: NodeJS.ProcessEnv, now: string | null): Promise<boolean> {
  return (ownStates(record, MANIFEST_PATH, await evidenceOf(root, record, journal, env)) ?? [record.manifest]).includes(now);
}
const MANIFEST_CHANGED = `${MANIFEST_PATH} changed while izzy-ds was applying the plan, ${SOMETHING_ELSE}; izzy-ds overwrote nothing in it; once the apply is rolled back, plan again`;
// The manifest as the transaction compares it: the path itself, never through a link put in its place meanwhile. A link's
// target can hold the very bytes that are expected, and the rename would then replace the link.
async function manifestBytes(root: string): Promise<Bytes | null> {
  const leaf = await lstat(path.join(await resolveInside(root, '.'), ...MANIFEST_PATH.split('/'))).catch(() => null);
  if (leaf?.isSymbolicLink()) throw new Error(`${MANIFEST_PATH} is now a link, put there by something else; izzy-ds left it as it is`);
  return readOrNull(root, MANIFEST_PATH);
}
// The check right before a rename or an unlink (writeFileSafe's beforeRename, removeFileSafe's beforeUnlink): the manifest
// still holds `digest` (null: absent).
const manifestStill = (root: string, digest: string | null, why: string) => async (): Promise<void> => {
  if (digestOf(await manifestBytes(root)) !== digest) throw new Error(why);
};

// Puts every touched path back as its copy holds it (a null copy: the path didn't exist, so it is removed), then the
// manifest. Every copy is checked before anything is written. Only paths that differ are written, each on its own, and
// every path the record has is accounted for (review I-3; round 3, row 6). Nothing is written or removed in a folder that isn't
// the recorded one (placeCheck), and through a link nothing is read there either (placeFirst, issue #224). After a stop such a
// path is kept, listed with the reason and its copy from before the apply, and the rollback finishes the rest (round 10, row
// 1); a rollback in the process that applied lists it in `left`, and `izzy-ds apply --rollback` then finishes it. Each path's
// outcome is decided from its bytes (round 9, row 2):
// - nothing to do: it holds its bytes from before the apply, or the file the apply created is gone;
// - after a stop (`afterStop`: `--rollback`, or an apply finishing an interrupted rollback), a conflict when it holds no
//   state the apply itself left it in (`results`): the team changed it since, so it is kept as it is, listed with its
//   copy from before the apply, or as one the apply had created (round 8, row 2; round 9, row 5; design §9.6);
// - otherwise it is reverted or deleted, unless the path itself is now a folder or a link: then it is kept, or left, as above.
// - Codex A2-4: in the process that applied, given `wrote` (every path a write of this process began on, while no command
//   ran whose results went unrecorded), a path outside it holding no state the apply left is the team's, saved while the
//   apply ran: nothing is written over it; it is left, and `izzy-ds apply --rollback` keeps it as a conflict.
async function restore(root: string, record: PendingRecord, copies: ReadonlyMap<string, Copy>, manifest: Copy | undefined, afterStop: boolean, wrote: ReadonlySet<string> | undefined, ev: Evidence, notWritten: string, resumed: boolean): Promise<Restored> {
  const restored: string[] = [];
  const left: string[] = [];
  const kept: Kept[] = [];
  const copyOf = (p: string, data: Bytes | null) => (data === null ? null : p === MANIFEST_PATH ? manifestCopy(record.id) : (record.backups[p] ?? backupPath(record.id, p)));
  const realRoot = await resolveInside(root, '.');
  // `p`'s bytes, at `at` (issue #224). Issue #223: every look at the manifest's here is manifestBytes', never through a link
  // put in its place; it is a state file, with no link on its path, so its `at` is its own path
  const read = (p: string, at: string): Promise<Bytes | null> => (p === MANIFEST_PATH ? manifestBytes(root) : readOrNull(root, at));
  // 'done' when nothing is to be written; throws the content guard's refusal in the process that applied
  const decide = (p: string, data: Bytes | null, current: Bytes | null): 'done' | 'act' => {
    if (digestOf(current) === digestOf(data)) return 'done';
    const results = ownStates(record, p, ev);
    // round 17, row 5: an adopted record acts only on states its `results` list; a path it lists none for is kept and listed
    if (results === undefined && record.adopted === true) {
      kept.push({ path: p, why: NOT_LISTED, copy: copyOf(p, data) });
      return 'done';
    }
    // issue #223: nor is a manifest replaced that no list of states says the apply left (a record from before round 8)
    if (results === undefined && p === MANIFEST_PATH) throw new Error(MANIFEST_UNLISTED);
    if (results === undefined || results.includes(digestOf(current))) return 'act';
    // T1-2: in the process that applied, its own write is evidence even where the checkpoint can't be trusted
    if (!afterStop && wrote?.has(p) === true && unverifiedStates(record, p, ev).includes(digestOf(current))) return 'act';
    // issue #207: the apply saves the manifest and then still checks: one that holds no state the apply left was replaced
    // since (a checkout, a merge), though this process wrote it once, so it is never restored over
    if (!afterStop && p === MANIFEST_PATH) throw new Error(MANIFEST_REPLACED);
    if (afterStop) {
      kept.push({ path: p, why: unverifiedStates(record, p, ev).includes(digestOf(current)) ? UNVERIFIED : null, copy: copyOf(p, data) });
      return 'done';
    }
    // The content guard (round 7, row 1(b), on any file system): a file at a path that was absent when the apply began
    // is deleted only when it holds what a step of the plan wrote there; anything else is someone else's. Its known
    // limit (round 8, row 5): a team file holding exactly the bytes the apply wrote, at a path the apply created, can't be
    // told apart from the apply's own, and is deleted as the apply's. Its siblings, the placed-folder limit with no birth
    // time (round 9, row 1) and the re-made begin-time folder limit (round 10, row 2), are at samePlaced and sameId.
    if (data === null) throw new PlanError('invalid', "it isn't the file the apply wrote");
    if (wrote !== undefined && !wrote.has(p)) throw new Error(notWritten); // Codex A2-4
    return 'act';
  };
  // Round 12, row 2: a path whose copy can't be used is decided from the file alone, and never refused over: nothing to do
  // when it holds its version from before the apply; a conflict when it holds no state the apply left it in; otherwise it
  // is kept as it is (after a stop) or listed (in the process that applied), with the reason
  const unputtable = async (p: string, at: string, missing: string, before: string | null | undefined) => {
    const now = await read(p, at).then(
      (b) => ({ digest: digestOf(b) }),
      () => null,
    );
    if (now !== null && before !== undefined && now.digest === before) return;
    const results = ownStates(record, p, ev);
    // T1-2: a planned state no trusted checkpoint vouches for is neither the apply's nor known to be the team's
    const team = now !== null && results !== undefined && !results.includes(now.digest) && !unverifiedStates(record, p, ev).includes(now.digest);
    if (afterStop && results === undefined && record.adopted === true) kept.push({ path: p, why: NOT_LISTED, copy: null, note: missing });
    else if (afterStop) kept.push(team ? { path: p, why: null, copy: null, note: missing } : { path: p, why: missing, copy: null });
    else left.push(`${p}: ${missing}`);
  };
  const put = async (p: string, c: Copy, before: string | null | undefined) => {
    let at = p;
    // whether `p`'s folder is the recorded one (`at`: its file there); if not, the path is kept (after a stop) or left
    const inPlace = async (): Promise<boolean> => {
      const place = await placeCheck(root, record, p, resumed).catch((e: unknown) => ({ why: messageOf(e) }));
      if (place !== null && 'at' in place) at = place.at;
      if (place === null || 'at' in place) return place !== null;
      const note = await linkNote(root, p).catch(() => '');
      const why = `${place.why}${note}`;
      const was = note === '' ? linkedPlace(record, p) : placeBegan(record, p); // where a link is, or was, its path leads elsewhere
      if (afterStop) kept.push({ path: p, why, ...('missing' in c ? { copy: null, note: c.missing } : { copy: copyOf(p, c.bytes) }), ...(was === undefined ? {} : { at: was }) });
      else left.push(`${p}: ${why}`);
      return false;
    };
    // review 2 of #282: nothing was there to delete, and its folder is where it was: the file can have come back with it
    // meanwhile. One look, and no second delete: a file that is there now is listed
    const stillMissing = async (): Promise<void> => {
      const why = await lstat(path.join(realRoot, ...at.split('/'))).then(
        () => 'it was missing when izzy-ds came to delete it, and is there now',
        (e: unknown) => (isMissing(e) ? null : `it was missing when izzy-ds came to delete it, and izzy-ds can't look there now (${codeOf(e) || messageOf(e)})`),
      );
      if (why === null) return;
      const was = linkedPlace(record, p);
      if (afterStop) kept.push({ path: p, why, copy: null, ...(was === undefined ? {} : { at: was }) });
      else left.push(`${p}: ${why}`);
    };
    const first = await placeFirst(root, record, p);
    if (first && !(await inPlace())) return;
    if ('missing' in c) return unputtable(p, at, c.missing, before);
    const data = c.bytes;
    try {
      // the bytes first: reading changes nothing, and a path that needs nothing, or is the team's, needs no folder of the
      // apply's (round 9, row 2). One that can't be read here (it leads out of the repo) is decided after the checks
      const early = await read(p, at).then(
        (b) => ({ bytes: b }),
        () => null,
      );
      if (early !== null && decide(p, data, early.bytes) === 'done') {
        // review of #282: the folder may have gone with the file since it was looked at, so an absent one asks for it again
        if (first && data === null && early.bytes === null && (await inPlace())) await stillMissing();
        return;
      }
      if (!first && !(await inPlace())) return;
      // the path itself (round 10, row 1): a folder or a link the team put there gets nothing written or removed through it
      const leaf = await lstat(path.join(realRoot, ...at.split('/'))).catch(() => null);
      if (leaf?.isSymbolicLink()) throw new Error('it is now a link');
      if (leaf?.isDirectory()) throw new Error('it is now a folder');
      const current = early !== null ? early.bytes : await read(p, at);
      if (early === null && decide(p, data, current) === 'done') return;
      // issue #223: the manifest is asked once more, inside the write or the delete, right before it is replaced or removed
      const still = p === MANIFEST_PATH ? manifestStill(root, digestOf(current), MANIFEST_MOVED) : undefined;
      if (data === null) {
        let missing = false as boolean;
        await removeFileSafe(root, at, { missing: () => void (missing = true), ...(still === undefined ? {} : { beforeUnlink: still }) });
        if (missing) {
          // it went meanwhile, and its folder may have gone with it: then it is listed
          if (!first || (await inPlace())) await stillMissing();
          return;
        }
      } else {
        // round 15, row 5: with its mode when the apply began, whatever the umask (a file the apply deleted is made again)
        const bits = process.platform === 'win32' || record.modes === undefined || !Object.hasOwn(record.modes, p) ? undefined : record.modes[p];
        await writeFileSafe(root, at, data, { temp: tempNameFor(record.id, 'file', p), ...(bits === undefined ? {} : { mode: bits }), ...(still === undefined ? {} : { beforeRename: still }) });
        await ownLikeFolder(root, at); // round 12, row 1(c)
      }
      restored.push(p);
    } catch (e) {
      // every path the record has is accounted for: one that can't be put back is kept after a stop (round 10, row 1), or
      // left in the process that applied, with the reason
      const why = messageOf(e);
      if (afterStop) kept.push({ path: p, why, copy: copyOf(p, data) });
      else left.push(`${p}: ${why}`);
    }
  };
  for (const [p, c] of copies) {
    if (onlyRead(record, p, ev)) continue;
    await put(p, c, Object.hasOwn(record.base, p) ? record.base[p] : undefined);
  }
  if (manifest !== undefined) await put(MANIFEST_PATH, manifest, record.manifest);
  return { restored, left, kept };
}

// Restores the copies and removes the debris; then, when nothing was left, cleans up (finishCleanUp): clears `pending`,
// sweeps staging and drops the per-user record. In the process that applied, a path or folder left keeps all three, and
// `izzy-ds apply --rollback` finishes it. After a stop nothing is left: what the rollback can't safely undo, or the team
// changed since, is kept and listed, and it finishes (round 10, row 1). The staging folder then stays, marked kept
// (`keptMarker`), until the team deletes it, whenever a kept path has a version from before the apply in it (round 8,
// row 2). A record already marked with its kept list is a rollback stopped in its clean-up (round 11, row 3): its restores
// are done, so only the clean-up is finished, and the list it recorded is the one reported.
async function rollBack(root: string, record: PendingRecord, was: JournalOnDisk, env: NodeJS.ProcessEnv, afterStop: boolean, wrote?: ReadonlySet<string>, moved = false, tell?: Tell, loaded?: Loaded): Promise<Restored> {
  if (record.listed !== undefined) throw await finishListed(root, record, was, env); // round 17, row 1: nothing to restore
  if (record.kept !== undefined) return finishCleanUp(root, record, was, env, { restored: [], left: [], kept: record.kept }, afterStop, false, tell, true);
  // durably marked first (round 3, row 4): a run killed during the restores leaves a journal a later apply or --rollback
  // finishes rolling back, never one it resumes as if the restored steps were still done
  // every copy is looked at first (round 12, row 2: none is refused over; restore decides each path from its file)
  const { copies, manifest } = loaded ?? (await loadCopies(root, record));
  const marked = (j: Journal) => isOwnPending(j.pending, record) && j.pending.rollingBack === true;
  // issue #234: `moved`: the process that applied met a changed journal already. That stays so whatever the journal holds a
  // moment later (it can come back, and the files that came with the other one stay): it is not written, here or below
  let edit: PendingEdit = { disk: was, changed: moved };
  // issue #234: this user's record first, whatever the journal says: a checkout can bring back a journal that names the apply
  // without the mark, or none, and no apply may then resume, or start, over a rollback under way (round 12, row 3)
  const resumed = record.rollingBack === true;
  if (!resumed) record = await markRecord(root, record, env, { rollingBack: true });
  if (!moved && !marked(was.journal)) {
    try {
      edit = await endPending(root, record, was, (p) => ({ ...p, rollingBack: true }), afterStop);
    } catch (e) {
      if (!(e instanceof JournalChanged)) throw e;
      edit = { disk: was, changed: true }; // in the process that applied: the changed journal is met again, and named, by the clean-up
    }
  }
  const { journal } = edit.disk;
  // issue #234: a changed journal says a checkout or a merge happened, and it can have brought any other file too. From then on
  // that this process wrote a path says nothing of what it holds now: only its bytes do, as after a stop
  const outcome = await restore(root, record, copies, manifest, afterStop, edit.changed ? new Set() : wrote, await evidenceOf(root, record, journal, env), edit.changed ? REPLACED_SINCE : NEVER_WROTE, resumed);
  // issue #256: best effort, as forgetFolders below: not saved, a run killed in the sweep lists a file it deleted itself.
  // `record` stays as it was: what the sweep then can't remove is still the apply's own, and is named for it
  const unsettled = Object.keys(record.backups).filter((p) => outcome.kept.some((k) => k.path === p) || outcome.left.some((l) => l.startsWith(`${p}: `)));
  let going = false;
  const swept = await removeDebris(root, record, true, async () => {
    going = await markGoing(root, record, env, unsettled).catch(() => false);
  });
  for (const { path: rel, why, at } of await foldersLeft(root, record, outcome.kept)) {
    if (afterStop) outcome.kept.push({ path: rel, why, copy: null, ...(at === undefined ? {} : { at }) });
    else outcome.left.push(`${rel}: ${why}; izzy-ds left it as it is`);
  }
  for (const d of record.displaced ?? []) sayDisplaced(record, outcome, d, afterStop); // round 17, row 2: kept and reported, never swept
  if (edit.changed && afterStop) outcome.kept = withJournal(outcome.kept, journalKept(record.id, edit)); // issue #234
  if (outcome.left.length > 0) {
    // issue #246: the folders this rollback removed leave the record, so the --rollback that finishes it doesn't take them, and
    // the files it deleted in them, for gone with something else; those marked as going (markGoing) and still there are
    // placed again. Not saved, that one says of such a folder that the apply was putting it there when it stopped
    if (swept.length > 0 || going) await forgetFolders(root, record, env, swept).catch(() => undefined);
    if (edit.changed) outcome.left.push(`${JOURNAL_PATH}: it changed while izzy-ds was applying the plan, ${SOMETHING_ELSE}; izzy-ds left it as it is`);
    return outcome;
  }
  return finishCleanUp(root, await markRolledBack(root, record, env, outcome.kept, edit.changed && !afterStop ? undefined : edit.disk), edit.disk, env, outcome, afterStop, edit.changed, tell);
}

// An entry of the record's `displaced` list joins what the rollback says: its kept list after a stop; in the process that applied
// what it left, so it isn't finished and `izzy-ds apply --rollback` says it again (issue #251: that one's message is the last
// that names the file). A path the rollback lists itself stays one line, with both reasons: the entry is its note, as a file
// with such an entry was the apply's to create and so has no copy, and no other note.
function sayDisplaced(record: PendingRecord, outcome: Restored, d: Kept, afterStop: boolean): void {
  if (!afterStop) {
    const why = d.why?.split(FIND_IT)[0];
    const own = outcome.left.findIndex((l) => sameFile(record, l.slice(0, l.indexOf(': ')), d.path));
    if (own === -1) outcome.left.push(`${d.path}: ${why}`);
    else outcome.left[own] = withHint(outcome.left[own]!, `also, ${why}`);
    return;
  }
  const own = outcome.kept.findIndex((k) => sameFile(record, k.path, d.path));
  if (own === -1 || d.why === null) outcome.kept.push(d);
  else outcome.kept[own] = { ...outcome.kept[own]!, note: d.why };
}

// Round 11, row 3: the full kept list, every item with its reason and its copy, written durably in the per-user record
// before anything else of the clean-up changes (the record is written in full, synced, and renamed into place).
// Issue #234: with the list goes the digest of the journal it is saved beside, as the clean-up leaves it (`journal`, until then the
// one from when the apply began), so the run that finishes this clean-up names a journal that changed after this, and no other.
async function markRolledBack(root: string, record: PendingRecord, env: NodeJS.ProcessEnv, kept: readonly Kept[], beside?: JournalOnDisk): Promise<PendingRecord> {
  const list = kept.map((k) => ({ path: k.path, why: k.why, copy: k.copy, ...(k.note === undefined ? {} : { note: k.note }), ...(k.at === undefined ? {} : { at: k.at }) }));
  return markRecord(root, record, env, { kept: list, ...(beside === undefined || record.journal === undefined ? {} : { journal: journalLeft(record, beside) }) });
}
function journalLeft(record: PendingRecord, { journal, digest }: JournalOnDisk): string | null {
  if (!isOwnPending(journal.pending, record)) return digest;
  return record.journal === null && journal.entries.length === 0 ? null : sha256(journalText({ ...journal, pending: null }));
}
// The record of this transaction, with `mark` added, written durably (the same write as every record update).
async function markRecord(root: string, record: PendingRecord, env: NodeJS.ProcessEnv, mark: Partial<Pick<PendingRecord, 'kept' | 'rollingBack' | 'journal'>>): Promise<PendingRecord> {
  const next: PendingRecord = { ...record, ...mark };
  await updateRecords(root, env, (all, realRoot) => {
    if (all.get(realRoot)?.id === record.id) all.set(realRoot, next);
  });
  return next;
}

// The record without the identities of `gone`, saved as every update of it.
async function forgetFolders(root: string, record: PendingRecord, env: NodeJS.ProcessEnv, gone: readonly string[]): Promise<void> {
  const places = folderPlaces(record); // the sweep names a folder by one of its spellings, and the record may hold the other
  const segments = Object.fromEntries(Object.entries(record.segments ?? {}).filter(([rel]) => !gone.some((g) => onePlace(places, g, rel))));
  await updateRecords(root, env, (all, realRoot) => {
    if (all.get(realRoot)?.id === record.id) all.set(realRoot, { ...record, segments });
  });
}

// The clean-up of a rollback whose restores are done (round 11, row 3), in an order that leaves every stop in it
// recognisable by the record markRolledBack marked first:
// 1. kept.txt, when a kept path has a version from before the apply: the staging folder stays for the team;
// 2. the journal's `pending` cleared (a journal this transaction created goes with it, round 2, M-1; one that was there
//    keeps its entries. If that save fails, `pending` stays on disk marked rolling back, and --rollback finishes it, round
//    4, row 5);
// 3. the sweep of staging and of `.izzy-ds`'s debris;
// 4. `tell`: what the rollback has to say is said (issue #309), from what the record holds;
// 5. the record dropped, last.
// A stop before 5 leaves the marked record: the next --rollback (or an apply finishing the rollback) does 1 to 5 again
// and reports the recorded list, and an apply refuses until it has. After 5 the rollback is over.
type Tell = (outcome: Restored) => Promise<void>;
async function finishCleanUp(root: string, record: PendingRecord, was: JournalOnDisk, env: NodeJS.ProcessEnv, outcome: Restored, afterStop: boolean, moved = false, tell?: Tell, again = false): Promise<Restored> {
  // the staging folder is kept only for a kept path with a version from before the apply (round 9, row 5: a file the
  // apply created has none), and only while it is there: a copy the team deleted since isn't made again
  // Codex re-check 4, T2-1: only into the folder this record's begin made (stagingHeld): one moved in at its name since
  // (a stop between the kept list and this) may hold another apply's only copies, and is left as it is, named
  const held = await stagingHeld(root, record);
  if (held === 'other') noteOnce(await unclaimedNote(root, record.id));
  // `again`: a run stopped in this clean-up wrote it already, whole, and a person may have written in it since: not made again
  if (outcome.kept.some((k) => k.copy !== null) && held === 'held' && !(again && (await isKept(root, record.id)))) {
    await assertStagingReal(root, record.id);
    await writeFileSafe(root, keptMarker(record.id), keptNote(record.id, await presentKept(root, record, outcome.kept)), { temp: tempNameFor(record.id, 'file', keptMarker(record.id)) });
    await ownPathLikeFolder(root, keptMarker(record.id));
  }
  try {
    if (moved && !afterStop) throw new JournalChanged(); // issue #234: met before, so not asked again (rollBack)
    const edit = await endPending(root, record, was, () => null, afterStop);
    if (edit.removed === true && (edit.changed || outcome.kept.some((k) => k.path === JOURNAL_PATH))) {
      // issue #234: the saved list says it was kept; that one was put back since, and has just been deleted
      outcome = { ...outcome, kept: outcome.kept.filter((k) => k.path !== JOURNAL_PATH) };
      record = await markRolledBack(root, record, env, outcome.kept, edit.disk);
      noteOnce(`${JOURNAL_PATH} changed while the apply ran and was put back since; izzy-ds removed it, because the apply had made it and it held only the apply's own pending mark`);
    } else if (edit.changed) {
      outcome = { ...outcome, kept: withJournal(outcome.kept, journalKept(record.id, edit)) };
      record = await markRolledBack(root, record, env, outcome.kept, edit.disk);
    }
  } catch (e) {
    if (e instanceof JournalChanged) {
      // issue #234: in the process that applied, the changed journal stays, named in the record's kept list, and so does the
      // record: --rollback, which reads that journal afresh, ends the transaction
      await markRolledBack(root, record, env, withJournal(outcome.kept, journalKept(record.id, { disk: was, changed: true })));
      throw new ApplyError(
        withHint(
          `rolling back finished, but ${JOURNAL_PATH} changed while izzy-ds was applying the plan, ${SOMETHING_ELSE}, so izzy-ds overwrote nothing in it`,
          `run ${cli()} apply --rollback, which keeps it and ends the apply, then plan again`,
        ),
        { stepIndex: null, restored: outcome.restored, ran: [] },
      );
    }
    throw new ApplyError(`rolling back finished, but the journal couldn't be saved (${messageOf(e)}); run ${cli()} apply --rollback`, { stepIndex: null, restored: outcome.restored, ran: [] });
  }
  await sweepState(root, null, [record], env);
  await tell?.(outcome);
  await dropPrivateCheckpoint(root, record.id, env); // T1-2: before the record that claims it
  await updateRecords(root, env, (all, realRoot) => {
    if (all.get(realRoot)?.id === record.id) all.delete(realRoot);
  });
  return outcome;
}

// The marker that keeps a staging folder holding kept paths' versions from before the apply (rounds 8 and 10): a state path
// under it, so it can never be a backup key, read as a note by the team and by sweepState.
const keptMarker = (id: string) => backupPath(id, '.izzy-ds/kept.txt');
async function isKept(root: string, id: string): Promise<boolean> {
  const realRoot = await resolveInside(root, '.');
  return (await lstat(path.join(realRoot, ...keptMarker(id).split('/'))).catch(() => null))?.isFile() === true;
}
// The rollback's report of what it kept, after it finished everything else (round 8, row 2; round 10, row 1). A kept item
// with no usable copy says what became of it (round 12, rows 2 and 8).
const sentence = (s: string) => `${s[0]!.toUpperCase()}${s.slice(1)}`;
const keptLine = (k: Kept): string => {
  if (k.path === JOURNAL_PATH) return `${k.path}: ${k.why}`; // issue #234: journalKept says what was done with it
  // goneWith: not about the file at the path, so nothing was left there, and nothing is to be undone there
  if (k.why?.startsWith(WENT) === true) return `${k.path}: ${k.why}`;
  const { note, ...own } = k;
  if (note?.startsWith(WENT) === true) return `${keptLine(own)}. ${sentence(note)}`;
  const copy = k.copy !== null ? `. The version from before the apply is ${k.copy}` : k.note !== undefined ? `. ${sentence(k.note)}` : '';
  if (k.why === null) {
    // the apply may have stopped before it saved a manifest of its own, so the one there is never called its creation
    if (k.path === MANIFEST_PATH && k.copy === null && k.note === undefined) {
      return `${k.path}: changed since the apply stopped; izzy-ds kept your version (there was no manifest when the apply began, so there is no copy from before it)`;
    }
    return k.copy === null && k.note === undefined
      ? `${k.path}: changed since the apply stopped; izzy-ds kept your version (the apply had created it)`
      : `${k.path}: changed since the apply stopped; izzy-ds kept your version${copy}`;
  }
  // issue #224: what is left to do, in the folder the apply worked in
  const undo = k.at === undefined || k.note !== undefined ? '' : `. To undo it in the folder the apply worked in, ${k.copy === null ? `delete ${k.at}, if the apply created it` : `copy ${k.copy} over ${k.at}`}`;
  return `${k.path}: ${k.why}; izzy-ds left it as it is${copy}${undo}`;
};
// Round 12, row 8: the kept list as it stands when it is printed: a copy that is gone since (the team deleted staging after
// the list was recorded) is named as gone, never as a version to find. Round 13, row 6: a copy is only what copyState
// takes for one, a regular file holding the bytes staged for that path; anything else there (a folder, a link, a file the
// team changed) is named as changed.
async function presentKept(root: string, record: PendingRecord, kept: readonly Kept[]): Promise<Kept[]> {
  const out: Kept[] = [];
  const other = (await stagingHeld(root, record)) === 'other'; // T2-1: a copy is never read from another folder
  for (const k of kept) {
    if (k.copy !== null && other) {
      out.push({ ...k, copy: null, note: NOT_ITS_STAGING });
      continue;
    }
    if (k.copy === null) {
      out.push(k);
      continue;
    }
    const digest = k.path === MANIFEST_PATH ? record.manifest : Object.hasOwn(record.base, k.path) ? record.base[k.path] : undefined;
    const now = await copyState(root, k.copy, digest);
    out.push('bytes' in now ? k : { ...k, copy: null, note: now.missing });
  }
  return out;
}
const keptList = (id: string, kept: readonly Kept[]) =>
  `${kept.every((k) => k.why === null) ? 'izzy-ds kept files that changed since the apply stopped' : "izzy-ds kept what it couldn't safely undo"}: ` +
  kept.map(keptLine).join('. ') +
  (kept.some((k) => k.copy !== null) ? `. Delete ${stagingDir(id)} once you no longer need it.` : '.');
// kept.txt, the note in a kept staging folder: every kept item as the rollback listed it, created-file conflicts and kept
// folders included (round 11, row 3), one per line.
const KEPT_BY_ROLLBACK = 'izzy-ds left these as they are when it rolled back an apply that had stopped';
const keptNote = (id: string, kept: readonly Kept[]) =>
  `${KEPT_BY_ROLLBACK}; delete ${stagingDir(id)} once you no longer need the versions from before the apply\n` +
  kept.map((k) => `- ${keptLine(k)}\n`).join('');

// Round 14, row 4: what a run says besides its result, each once: a staging folder no record of this user's claims. The
// sink is the run's own (applyPlan's and rollbackPending's `note`), carried through its calls.
const notes = new AsyncLocalStorage<{ seen: Set<string>; note: ((s: string) => void) | undefined; left?: ((s: string) => void) | undefined; report?: ApplyOptions['report']; reportMs?: number | undefined }>();
// Issue #309: a rollback's end, said before its record goes. One that can't be written leaves the record for the next run.
// It is said while this run holds both locks, and a live run's lock is never taken over, so it has a bound (review 1 of #335): a
// reader that has stopped reading a full pipe would hold up every later run for as long as it lives. 30 s: any reader that is
// still reading empties a pipe in milliseconds, and a person who waits for the locks sees them go within a minute. What isn't
// out by then counts as not said.
const REPORT_MS = 30_000;
/** A rollback that finished and couldn't say what it has to say: its record is there, and the next run says it. Its message is
 * complete, commands included: a caller prints it as it is, since what a report waited for can still be stalled. */
export class NotSaid extends ApplyError {}
async function reportEnd(end: RollbackEnd): Promise<void> {
  const sink = notes.getStore();
  if (sink?.report === undefined) return;
  const ms = sink.reportMs ?? REPORT_MS;
  let timer: NodeJS.Timeout | undefined;
  const late = new AbortController();
  try {
    await Promise.race([
      sink.report(end, late.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          late.abort();
          reject(new Error(`nothing read it within ${ms / 1000} s`));
        }, ms);
      }),
    ]);
  } catch (e) {
    throw new NotSaid(withHint(`the rollback finished, but izzy-ds couldn't write what it has to say (${messageOf(e)}), so it keeps that for the next run`, `run ${cli()} apply --rollback to read it`), {
      stepIndex: null,
      restored: [...end.restored],
      ran: [],
    });
  } finally {
    clearTimeout(timer);
  }
}
function noteOnce(s: string): void {
  const sink = notes.getStore();
  if (sink === undefined || sink.seen.has(s)) return;
  sink.seen.add(s);
  sink.note?.(s);
}
// Round 17, row 5: one this run may not mark kept (another uid's folder, or one on a link) has no way out: --adopt lists it,
// never takes it over, and couldn't mark it, so naming --adopt would send every run back to it.
const unclaimedForeign = (id: string) =>
  `${stagingDir(id)} holds copies from an apply that no record of this user's claims, in a folder this user can't mark kept; izzy-ds never takes it over or deletes it`;
async function unclaimedNote(root: string, id: string): Promise<string> {
  try {
    await assertStagingReal(root, id);
  } catch (e) {
    return messageOf(e); // a link or a file: never read through, and its own way out (remove it)
  }
  return (await canKeep(root, id)) ? unclaimed(id) : unclaimedForeign(id);
}
// Round 16: never an invitation to delete a staging folder that holds copies; --adopt is its way out.
const unclaimed = (id: string) =>
  `${stagingDir(id)} holds copies from an apply that no record of this user's claims; if no izzy-ds run (here, in a container or on another machine) ` +
  `has it pending, run ${cli()} apply --rollback --adopt`;

// `.izzy-ds`'s own debris (round 2, M-1). Round 14, rows 4 and 5: a run removes only what its own records claim, whatever an
// owner.json says:
// - each staging folder in `ids`, the digests of this run's own transactions (its per-user record's), except `keep`'s and
//   one marked kept (a rollback after a stop kept paths, rounds 8 and 10), each through removeStagingDir (no symlink on its
//   path), then `.izzy-ds/staging` once it is empty;
// - the temp files of the journal, the manifest, plan.json and plan.diff, by the exact names tempNameFor derives (round 8,
//   row 6: no pattern, so a team's `.izzy-tmp-*` entry stays), for those digests and the plans this user made here
//   (plansMadeHere, its plan record: a planning run records its digest before writePlan, round 8b), but never for a digest
//   whose staging folder another run's owner.json names.
// Any other staging folder is left in place. One that no owner.json of another run claims (lost with the journal, or from
// before round 13) is named once, never blocking: it may hold the only copies of a transaction whose record is elsewhere.
async function sweepState(root: string, keep: string | null, records: readonly PendingRecord[], env: NodeJS.ProcessEnv): Promise<void> {
  const ids = records.map((r) => r.id);
  const realRoot = await resolveInside(root, '.');
  if (!(await realFolder(realRoot, '.izzy-ds'))) return;
  const sweepTemps = async (id: string) => {
    for (const target of [JOURNAL_PATH, MANIFEST_PATH, PLAN_PATH, PLAN_DIFF_PATH]) {
      const temp = `.izzy-ds/${tempNameFor(id, 'file', target)}`;
      if ((await lstat(path.join(realRoot, ...temp.split('/'))).catch(() => null))?.isFile()) await removeFileSafe(root, temp);
    }
  };
  const own = new Set(ids);
  const me = await whoAmI(env);
  const staged = (await realFolder(realRoot, STAGING_ROOT)) ? await readdir(path.join(realRoot, STAGING_ROOT)).catch(() => [] as string[]) : null;
  const gone: string[] = [];
  const others = new Set<string>();
  for (const name of [...(staged ?? [])].sort()) {
    const id = `sha256:${name}`;
    if (!DIGEST_PATTERN.test(id) || id === keep) continue;
    if (await isKept(root, id)) continue;
    if (own.has(id)) {
      gone.push(id);
      continue;
    }
    const owner = await trustedOwner(root, id);
    if (owner !== null && ('unreadable' in owner || me === null || (await ownerOf(root, owner, me, id, false, env)).kind !== 'me')) others.add(id);
    else noteOnce(await unclaimedNote(root, id));
  }
  const swept = new Set([...ids, ...(await plansMadeHere(root, env))].filter((id) => !others.has(id)));
  for (const id of swept) await sweepTemps(id);
  if (staged === null) return;
  for (const id of gone) {
    // S2-1: only the folder the record's begin made; another one moved in at its name is left, and named
    if ((await stagingHeld(root, records.find((r) => r.id === id)!)) === 'held') await removeStagingDir(root, id);
    else noteOnce(await unclaimedNote(root, id));
  }
  // rmdir removes only an empty folder (the WRITE_ALLOWLIST waiver)
  await rmdir(path.join(realRoot, STAGING_ROOT)).catch(() => undefined);
}

// The success clean-up, also run for a plan the journal already lists (a run killed before it finished, round 2, M-1):
// the staging copies while the per-user record still claims them (round 14, row 4), then the record, then plan.diff and
// plan.json last, so a kill before the end leaves the plan for the next run to finish the clean-up with.
// `claimed`: this run's per-user record holds `digest` (an apply that has just finished, or one whose record is still here).
// `keepRecord`: a remove's record outlives this clean-up (it is dropped once the manifest and the journal are gone, R01).
async function cleanUpApplied(root: string, digest: string, env: NodeJS.ProcessEnv, claimed: PendingRecord | null, keepRecord = false): Promise<void> {
  await sweepState(root, null, claimed === null ? [] : [claimed], env);
  if (claimed !== null) await dropPrivateCheckpoint(root, digest, env); // T1-2: before the record that claims it
  if (!keepRecord) {
    await updateRecords(root, env, (all, realRoot) => {
      if (all.get(realRoot)?.id === digest) all.delete(realRoot);
    });
  }
  // group a's cross item 2 (A1-5, A1-2): the plan files go only while plan.json still holds the applied plan; a plan another
  // run published since (a different digest), or one that can't be read, is left with its diff
  let published: unknown;
  try {
    published = (JSON.parse(await readTextSafe(root, PLAN_PATH)) as { digest?: unknown } | null)?.digest;
  } catch {
    return;
  }
  if (published !== digest) return;
  await removeFileSafe(root, PLAN_DIFF_PATH);
  await removeFileSafe(root, PLAN_PATH);
}

// Finishing a remove (Task 16). A remove commits as every plan does: the manifest, then the journal entry with `pending`
// cleared (applyLocked, step 7), so up to that write a stop or a failure is rolled back from the staged copies, the
// journal and the manifest among them, and nothing is removed. Past it the remove is applied, and what is left is its
// clean-up: the manifest, then cleanUpApplied (staging, plan.diff and plan.json), then the journal, then this user's record
// last (issue #223: the staged copies outlive a manifest that can't be deleted). Review 1, R01: the record's `removing` (written with `completed`, before the journal names the remove applied) holds
// the digests of the manifest and the journal the commit left; each of the two deletes happens under the checkout lock,
// and only while the file still holds that digest and the record still claims this remove. A journal whose last entry is a
// remove, with nothing pending, is a remove stopped in that clean-up only with such a record: every apply and --rollback
// finishes it first, and planning refuses until one has (mayPlan). Without the record (a journal restored or edited to end
// in a remove, or another user's) nothing is deleted: it is refused, naming the files. A record left after both deletes
// (a stop before it was dropped) is dropped by the next apply or --rollback (removalLeft).
// Z13: a plan's install as the reader's shell runs it: as planned from the checkout, else with the package manager's folder
// flag naming the package folder's absolute path (a shell elsewhere: apply --root)
async function installIn(root: string, plan: Plan, step: Extract<ApplyStep, { kind: 'run' }>): Promise<string> {
  const shell = shellFolder.getStore();
  const realRoot = await realpath(root).catch(() => path.resolve(root));
  const pm = plan.packageManager;
  if (shell === undefined || pm === null || (await realpath(shell).catch(() => path.resolve(shell))) === realRoot) return step.command.join(' ');
  const { install, dirFlag } = PM_COMMANDS[pm];
  const folder = path.join(realRoot, ...(plan.packageDir ?? '.').split('/'));
  return [install[0]!, dirFlag, printedWord(folder), ...install.slice(1)].join(' ');
}
// Issue #139: the same as an instruction. Corepack picks pnpm or Yarn from the folder the shell is in, before the manager reads
// `--dir` or `--cwd` (prepareRun starts them in the package for that reason), so theirs says to change into the package first.
export async function installAgain(root: string, plan: Plan, step: Extract<ApplyStep, { kind: 'run' }>, again: string): Promise<string> {
  const shell = shellFolder.getStore();
  const realRoot = await realpath(root).catch(() => path.resolve(root));
  const atRoot = shell === undefined || (await realpath(shell).catch(() => path.resolve(shell))) === realRoot;
  const pm = plan.packageManager;
  const dir = plan.packageDir ?? '.';
  if (pm === null || pm === 'npm' || (atRoot && dir === '.')) return `run ${await installIn(root, plan, step)}${again}`;
  return `change into ${printedWord(atRoot ? dir : path.join(realRoot, ...dir.split('/')))} and run ${PM_COMMANDS[pm].install.join(' ')} there`;
}
function unfinishedRemove(journal: Journal | null): JournalEntry | null {
  const last = journal?.entries.at(-1);
  return journal != null && journal.pending === null && last?.command === 'remove' ? last : null;
}
const removeUnfinished = (id: string) => new PlanError('pending', `the remove ${id} was applied but stopped before it deleted ${JOURNAL_PATH}; run ${cli()} apply to finish it`);
// Z05: both ways out, named for the reader's shell: finish the removal by deleting the state files left, or keep the setup
// by bringing both back from git
async function removeUnproven(root: string, id: string): Promise<PlanError> {
  return new PlanError(
    'pending',
    `${JOURNAL_PATH} ends with the remove ${id}, but this user has no record of applying it in this checkout, so izzy-ds deletes neither ${JOURNAL_PATH} nor ${MANIFEST_PATH}. ${await bothWaysOut(root)}`,
  );
}
async function bothWaysOut(root: string): Promise<string> {
  const realRoot = await realpath(root).catch(() => path.resolve(root));
  const left = [];
  for (const rel of [JOURNAL_PATH, MANIFEST_PATH]) if ((await readOrNull(root, rel)) !== null) left.push(printedWord(path.join(realRoot, ...rel.split('/'))));
  return `To finish the removal, delete ${left.join(' and ')} yourself; to keep izzy-ds set up, bring both back from git as they were before that entry: git -C ${printedWord(realRoot)} checkout HEAD -- ${JOURNAL_PATH} ${MANIFEST_PATH}`;
}
// Issue #234: this user's record proves the remove, and something else changed the journal since its commit: neither state
// file is izzy-ds's to delete then. An apply refuses (removeJournalChanged); --rollback ends it (finishRemoveKept).
const removalJournalMoved = (record: PendingRecord, now: string | null): boolean => record.removing !== undefined && now !== record.removing.journal;
// Issue #234: whether `journal`, met by the resume of a stopped remove, holds the entries the remove was drafted for and no
// other: the remove deletes that file, so an entry merged in beside its `pending` would go with it. The record has the
// journal's digest from before the begin: the journal without `pending` has it, or staging's copy does (a journal whose text
// was formatted otherwise), with the same entries.
async function coversJournal(root: string, record: PendingRecord, journal: Journal): Promise<boolean> {
  if (record.journal === null) return journal.entries.length === 0;
  if (record.journal === undefined) return false;
  if (sha256(journalText({ ...journal, pending: null })) === record.journal) return true;
  const copy = await copyState(root, backupPath(record.id, JOURNAL_PATH), record.journal);
  if ('missing' in copy || copy.bytes === null) return false;
  return canonicalJson((JSON.parse(text(copy.bytes)) as Journal).entries) === canonicalJson(journal.entries);
}
// What it says comes from the journal that caused it: `lists`, whether that one holds the remove's entry, which is what
// --rollback goes by (finished, or undone). `deleted`: what this run's clean-up had deleted before it met that journal.
async function removeJournalChanged(root: string, id: string, lists: boolean, deleted: readonly string[] = []): Promise<PlanError> {
  const gone = !deleted.includes(MANIFEST_PATH) && (await stateDigest(root, MANIFEST_PATH)) === null ? `${MANIFEST_PATH} was gone already` : '';
  const files = deleted.length === 0 ? '' : `this run had deleted ${deleted.join(' and ')}`;
  const [failure, way] = lists
    ? [
        `the remove ${id} was applied, but ${JOURNAL_PATH} changed since, ${SOMETHING_ELSE}, so izzy-ds left it as it is`,
        `which finishes the remove. It leaves ${JOURNAL_PATH} as it is and says what is left to do`,
      ]
    : [
        `the clean-up of the remove ${id} stopped, because ${JOURNAL_PATH} changed meanwhile, ${SOMETHING_ELSE}, and doesn't list that remove; izzy-ds left it as it is`,
        `which undoes the remove as far as its copies are there. It leaves ${JOURNAL_PATH} as it is and lists what it couldn't put back`,
      ];
  return new PlanError('pending', withHint(withHint(withHint(failure, gone), files), `run ${cli()} apply --rollback, ${way}`));
}
// Whether the journal's bytes list `id` as applied; ones that can't be read as a journal list nothing.
function listsEntry(journal: Bytes | null, id: string): boolean {
  try {
    return journal !== null && (JSON.parse(text(journal)) as Journal).entries.some((e) => e.id === id);
  } catch {
    return false;
  }
}
// The clean-up deletes the manifest before the journal, so a journal that changes in between is met with the manifest gone.
const manifestDeleted = async (root: string) => ((await stateDigest(root, MANIFEST_PATH)) === null ? `; ${MANIFEST_PATH} is deleted already` : '');
async function finishRemoveKept(root: string, record: PendingRecord, env: NodeJS.ProcessEnv): Promise<ApplyError> {
  await cleanUpApplied(root, record.id, env, record, true);
  // Only ways that work from here: what the remove deleted is gone, its copies with it, so bringing the state files back from
  // git would leave izzy-ds half set up, and git's own version of them can hold the remove too
  const real = await realpath(root).catch(() => path.resolve(root));
  const left: string[] = [];
  for (const rel of [JOURNAL_PATH, MANIFEST_PATH]) if ((await stateDigest(root, rel)) !== null) left.push(rel);
  const failure =
    `the remove ${record.id} was applied, but ${JOURNAL_PATH} changed since, ${SOMETHING_ELSE}, so izzy-ds kept ${left.join(' and ')} and finished the rest${await manifestDeleted(root)}. ` +
    `To finish the removal, delete ${left.map((rel) => printedWord(path.join(real, ...rel.split('/')))).join(' and ')} yourself; to set izzy-ds up again, do that first, then run ${cli()} init`;
  const error = new ApplyError(failure, { stepIndex: null, restored: [], ran: [] });
  await reportEnd({ error, restored: [] }); // issue #309: its record is what makes the next run say this again
  await dropRemovalRecord(root, env, record.id);
  return error;
}
async function stateDigest(root: string, rel: string): Promise<string | null> {
  const text = await readOrNull(root, rel);
  return text === null ? null : sha256(text);
}
// The record that proves this checkout committed the remove `entry` (R01), whatever the state files hold now. `read`: how this
// user's record is read (planningRefusal passes doctor's read-only one).
async function removalRecord(entry: JournalEntry, read: () => Promise<PendingRecord | null>): Promise<PendingRecord | null> {
  const record = await read();
  return record === null || record.id !== entry.id || record.removing === undefined ? null : record;
}
// The journal proves the remove, and the manifest changed since its commit (a merge, a checkout): the one way out, which
// loses nothing but what the remove takes anyway, and names the copy from before it while there is one.
async function removeManifestChanged(root: string, id: string): Promise<PlanError> {
  const realRoot = await realpath(root).catch(() => path.resolve(root));
  const copy = manifestCopy(id);
  const there = (await lstat(path.join(realRoot, ...copy.split('/'))).catch(() => null))?.isFile() === true;
  const failure =
    `the remove ${id} was applied, but ${MANIFEST_PATH} changed since, ${SOMETHING_ELSE}, so izzy-ds deleted neither it nor ${JOURNAL_PATH}. ` +
    `A remove deletes this file as its last step, so to finish, save what you need from it, delete ${printedWord(path.join(realRoot, ...MANIFEST_PATH.split('/')))} and run ${cli()} apply --rollback`;
  return new PlanError('pending', withHint(failure, there ? `the version from before the remove is ${copy} until then` : ''));
}
async function finishRemove(root: string, entry: JournalEntry, env: NodeJS.ProcessEnv, claimed: PendingRecord | null, stopped = true): Promise<void> {
  const mine = await removalRecord(entry, () => ownRecord(root, env));
  if (mine === null) throw await removeUnproven(root, entry.id);
  // issue #234: its rollback began (over another journal) and stopped: the copies it restores from are never swept here
  if (isMarked(mine)) throw rollbackUnfinished(mine.id);
  // issue #234: asked first, and once more inside each of the two deletes
  const deleted: string[] = [];
  const journalUnchanged = async () => {
    const there = await readOrNull(root, JOURNAL_PATH);
    if (removalJournalMoved(mine, digestOf(there))) throw await removeJournalChanged(root, entry.id, listsEntry(there, entry.id), deleted);
  };
  await journalUnchanged();
  // issue #223: the manifest goes first, asked once more inside its delete, and the copies are swept only after it: a
  // refusal leaves them
  const now = await stateDigest(root, MANIFEST_PATH); // null: deleted by an earlier, stopped run of this clean-up
  if (now !== null && now !== mine.removing!.manifest) throw await removeManifestChanged(root, entry.id);
  await removeFileSafe(root, MANIFEST_PATH, {
    beforeUnlink: async () => {
      await journalUnchanged();
      if (digestOf(await manifestBytes(root)) !== mine.removing!.manifest) throw await removeManifestChanged(root, entry.id);
    },
  });
  if (now !== null) deleted.push(MANIFEST_PATH);
  if (await stagingExists(root, entry.id)) deleted.push('the copies from before the remove');
  await cleanUpApplied(root, entry.id, env, claimed?.id === entry.id ? claimed : null, true);
  // while the journal is there, the next run knows the remove isn't finished; asked once more inside its delete (issue #234)
  await removeFileSafe(root, JOURNAL_PATH, {
    beforeUnlink: async () => {
      await journalAFile(root).catch(async (e: unknown) => {
        throw e instanceof JournalChanged ? await removeJournalChanged(root, entry.id, false, deleted) : e;
      });
      await journalUnchanged();
    },
  });
  await dropRemovalRecord(root, env, entry.id);
  if (stopped) noteOnce(`the remove ${entry.id} was applied but stopped before it finished; izzy-ds finished it`);
}
async function dropRemovalRecord(root: string, env: NodeJS.ProcessEnv, id: string): Promise<void> {
  await updateRecords(root, env, (all, realRoot) => {
    if (all.get(realRoot)?.id === id) all.delete(realRoot);
  });
}
// A remove's record left after both deletes (a stop before it was dropped): the journal and the manifest are gone.
async function removalLeft(root: string, record: PendingRecord | null): Promise<boolean> {
  return record?.removing !== undefined && (await stateDigest(root, JOURNAL_PATH)) === null && (await stateDigest(root, MANIFEST_PATH)) === null;
}

// The in-process rollback's report of what it couldn't put back. Its way out is `izzy-ds apply --rollback`, which after a
// stop finishes, keeping and listing what it can't safely undo (round 10, row 1), or names what it waits for (issue #224).
const leftMessage = (outcome: Restored): string =>
  `${outcome.restored.length === 0 ? 'it restored nothing' : `it restored ${outcome.restored.join(', ')}`} but couldn't restore ${outcome.left.join('; ')}; run ${cli()} apply --rollback`;

// ---- steps ----------------------------------------------------------------------------------------------------------

// `set-platform-config` at apply time (defensive: no Plan 3 command leaves one in a plan): the patch merged into the
// current config, the result parsed as a config, and `platforms.<p>.options` validated by that platform's adapter.
function platformConfigResult(step: Extract<ApplyStep, { kind: 'set-platform-config' }>, before: Bytes | null, index: number): string {
  const fail = (message: string) => new ApplyError(message, { stepIndex: index, restored: [], ran: [] });
  const field = `platforms.${step.platform}`;
  if (before === null) throw fail(`${field}: ${CONFIG_PATH} does not exist`);
  let merged: string;
  try {
    merged = mergePlatformPatch(text(before), step.platform, step.patch);
  } catch (e) {
    if (e instanceof PlatformPatchError) throw fail(e.message);
    throw e;
  }
  let options: unknown;
  try {
    options = parseConfig(merged).platforms[step.platform]?.options;
  } catch (e) {
    if (e instanceof ConfigError) throw fail(`${CONFIG_PATH} with ${field} merged is not a valid config: ${e.message}`);
    throw e;
  }
  const adapter = adapters.find((a) => a.platform === step.platform);
  if (adapter === undefined) throw fail(`${field}: no ${step.platform} adapter is installed to check its options`);
  const parsed = adapter.optionsSchema.safeParse(options ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw fail(`${[`${field}.options`, ...issue.path.map(String)].join('.')}: ${issue.message}`);
  }
  return merged;
}

// What a file step leaves at its path, given what is there before it.
function stepResult(step: FileStep, before: Bytes | null, index: number): Bytes | null {
  switch (step.kind) {
    case 'create':
      return bytes(step.contents);
    case 'integrate':
      return step.after === '' ? null : bytes(step.after); // an empty after removes the file
    case 'delete':
      return null;
    case 'record':
      return before; // no byte changes
    case 'managed-block':
      return bytes(upsertBlock(before === null ? '' : text(before), step.path, step.marker, step.block));
    case 'set-platform-config':
      return bytes(platformConfigResult(step, before, index));
  }
}

// What each step expects to find and leave, replayed from the files as they were at plan time (`initial`). A step
// whose own record of the file (an integrate's before, a delete's digest) disagrees with that replay is refused.
function expectations(plan: Plan, initial: ReadonlyMap<string, Bytes | null>): (Expected | null)[] {
  const state = new Map(initial);
  return plan.steps.map((step, i) => {
    const p = stepPath(step);
    if (step.kind === 'run' || p === null) return null;
    if (!state.has(p)) throw new PlanError('invalid', `${PLAN_PATH}: step ${i + 1} touches ${p}, which the plan's base doesn't list`);
    const before = state.get(p)!;
    const inconsistent = () => new PlanError('invalid', `${PLAN_PATH}: step ${i + 1} expects ${p} to hold something else than the steps before it leave; plan again`);
    if (step.kind === 'integrate' && (before === null ? step.before !== '' : sha256(before) !== sha256(step.before))) throw inconsistent();
    if ((step.kind === 'delete' || step.kind === 'record') && digestOf(before) !== step.digest) throw inconsistent();
    const after = stepResult(step, before, i);
    state.set(p, after);
    return { path: p, before, after };
  });
}

const PLAN_AGAIN = 'plan the command again';
const stale = (p: string, why: string) => new PlanError('stale', `the plan is stale: ${p} ${why}; re-run the command that made it`);

// The files the plan touches, as they are now, each still what the plan saw (`base`): otherwise PlanError('stale').
async function baseOnDisk(root: string, plan: Plan): Promise<Map<string, Bytes | null>> {
  const files = new Map<string, Bytes | null>();
  for (const [p, want] of Object.entries(plan.base)) {
    let data: Bytes | null;
    try {
      data = await readOrNull(root, p);
    } catch (e) {
      throw stale(p, `can't be read as the file it was planned against (${messageOf(e)})`);
    }
    if (digestOf(data) !== want) throw stale(p, want === null ? 'was created after the plan was made' : 'changed after the plan was made');
    files.set(p, data);
  }
  return files;
}

// When resuming: every touched path holds what it held at plan time or what one of the plan's steps on it leaves
// (a path two steps touch may hold the first one's result).
// A path that can't be read as a file now (a folder or a link out of the repo put there) is refused the same way (round 10,
// row 1): `izzy-ds apply --rollback` keeps it as it is, and finishes.
// Codex review A2-12: a path a completed step wrote must still hold what the last completed step on it left, a later step's
// result (a run stopped before its journal save), or a state the record lists for it after that write (a command's): a path that went
// back to its plan-time bytes is never skipped over as done, so the journal never records a result the disk doesn't hold.
// Codex re-check R1-12, R2-9, R3-12: one pass over the steps indexes each path's steps (in order, with their results'
// digests, each hashed once) and its last completed one, so each path is checked against its own history alone: the work
// is linear in the steps and paths, not their product (a 10,000-file sync stopped near its end). Exported for the cost test.
export async function assertResumable(root: string, plan: Plan, expected: readonly (Expected | null)[], done: readonly number[], record: PendingRecord): Promise<void> {
  const results = await stepsResults(root, record);
  const isDone = new Set(done);
  const begun = done.reduce((m, i) => Math.max(m, i + 1), 0);
  const history = new Map<string, { index: number; after: string | null }[]>();
  const lastDone = new Map<string, number>(); // the position in the path's history of its last completed step
  const ranDone = done.some((i) => plan.steps[i]?.kind === 'run');
  for (let i = 0; i < expected.length; i++) {
    const e = expected[i];
    if (e === null || e === undefined) continue;
    const p = e.path;
    let steps = history.get(p);
    if (steps === undefined) history.set(p, (steps = []));
    steps.push({ index: i, after: digestOf(e.after) });
    if (isDone.has(i)) lastDone.set(p, steps.length - 1);
  }
  for (const [p, want] of Object.entries(plan.base)) {
    let now: string | null;
    try {
      now = digestOf(await readOrNull(root, p));
    } catch (e) {
      const cut = await cutOff(root, plan.steps, e);
      if (cut !== null) throw new PlanError('stale', `${cut.path} ${cut.why}; run ${cli()} apply --rollback, then plan again`);
      throw new PlanError('stale', `${p} changed while the apply was interrupted (${messageOf(e)}); run ${cli()} apply --rollback, then plan again`);
    }
    const steps = history.get(p) ?? [];
    const last = lastDone.get(p);
    // Codex re-check 3, S1-6, S2-5, S3-5, S4-4: with byStep, a run step's recorded state enters the path's history as a
    // file step's planned one does: each by its step index. What counts is the state a step from the last completed write
    // on (the plan-time state, with none) up to the one the checkpoint shows begun left (ownStates' rule), so an install
    // that rewrote its lockfile and was checkpointed resumes, and one that never started keeps the lockfile's base check
    // Codex re-check 4, T2-6, T3-7, T4-5: a run step that recorded a state of the path is one of its writers, as a file
    // step is: once it is done, it can be the last completed writer, and the plan-time state no longer counts (a lockfile
    // put back after a checkpointed install is never skipped over as done)
    // Issue #23 (U2-3, U4-4): a done run step is a writer by the last state it recorded (recordResults appends each attempt's
    // in order), never an earlier attempt's: a lockfile put back to an earlier attempt's bytes is not what the step left. A
    // run step not done yet (its command may have run in an attempt that stopped) keeps every state, for the re-launch.
    if (results.byStep !== undefined) {
      const recorded = results.byStep[p] ?? [];
      const latest = new Map<number, number>();
      recorded.forEach(([i], k) => latest.set(i, k));
      const ran = recorded.filter(([i], k) => plan.steps[i]?.kind === 'run' && (!isDone.has(i) || latest.get(i) === k)).map(([i, d]) => ({ index: i, after: d }));
      const writers = ran.length === 0 ? steps : [...steps, ...ran].sort((a, b) => a.index - b.index);
      let lastWriter = -1;
      for (let k = 0; k < writers.length; k++) if (isDone.has(writers[k]!.index)) lastWriter = k;
      const from = lastWriter < 0 ? 0 : writers[lastWriter]!.index;
      if ((lastWriter < 0 && now === want) || writers.some((w) => w.index >= from && w.index <= begun && w.after === now)) continue;
      throw lastWriter < 0
        ? new PlanError('stale', `${p} changed while the apply was interrupted; run ${cli()} apply --rollback, then plan again`)
        : new PlanError('stale', `${p} no longer holds what the apply wrote to it before it was interrupted; run ${cli()} apply --rollback, then plan again`);
    }
    if (last !== undefined) {
      const leaves = steps.slice(last).map((st) => st.after);
      // the record lists every state the apply left the path in, in order, its plan-time one too: only those from the last
      // completed write on count (a command run after it)
      const listed = resultsOf(results, p) ?? [];
      const from = listed.lastIndexOf(leaves[0]!);
      if (leaves.includes(now) || (from >= 0 && listed.slice(from).includes(now))) continue;
      throw new PlanError('stale', `${p} no longer holds what the apply wrote to it before it was interrupted; run ${cli()} apply --rollback, then plan again`);
    }
    if (now === want || steps.some((st) => st.after === now)) continue;
    // T1-7: a record from before byStep listed a command's recorded state in `results` alone; once a run step is done,
    // a state it lists is the apply's own (a lockfile only an install wrote)
    if (ranDone && (resultsOf(results, p) ?? []).includes(now)) continue;
    throw new PlanError('stale', `${p} changed while the apply was interrupted; run ${cli()} apply --rollback, then plan again`);
  }
}

// The steps a pending transaction finished: the journal's `done`, and the prefix staging's progress file counts (A2-14).
async function doneSteps(root: string, plan: Plan, pending: PendingTransaction, env: NodeJS.ProcessEnv): Promise<number[]> {
  const n = await readProgress(root, pending.id, plan.steps.length, env);
  return [...new Set([...pending.done, ...Array.from({ length: n }, (_, i) => i)])].sort((a, b) => a - b);
}

// Adds states the apply itself left paths in to `results` (round 8, row 2), in the per-user record, synced, before the
// state is written (record before write, as for folders): only when one isn't recorded yet. Round 17, row 4: staging's copy
// of the steps gets the same results, in the same order, written first (0644 before its rename, under its derived temp
// name), then the record: a stop between the two leaves the copy holding every state the record holds and one more, which
// --adopt reads as it is and the owner's own rollback reads through stepsResults, so the apply's own change never looks
// like a team edit, whichever copy a later rollback reads.
// S1-6: a run step's states (`step`, its index) go in `byStep` under that index, when the record has it (ownStates).
async function recordResults(root: string, record: PendingRecord, env: NodeJS.ProcessEnv, states: Iterable<[string, string | null]>, step?: number): Promise<PendingRecord> {
  if (step !== undefined && record.byStep !== undefined) {
    const byStep: Record<string, [number, string | null][]> = {};
    // issue #23: a state is appended unless it is already this step's latest, so the last entry under a step's index is
    // always what its last attempt left (an attempt that goes back to an earlier attempt's state appends it again)
    for (const [p, now] of states) {
      const known = byStep[p] ?? record.byStep[p] ?? [];
      const latest = known.findLast(([i]) => i === step);
      if (latest === undefined || latest[1] !== now) byStep[p] = [...known, [step, now]];
    }
    if (Object.keys(byStep).length === 0) return record;
    return saveRecord(root, env, { ...record, byStep: { ...record.byStep, ...byStep } });
  }
  const added: Record<string, (string | null)[]> = {};
  for (const [p, now] of states) {
    const known = added[p] ?? resultsOf(record, p) ?? [];
    if (!known.includes(now)) added[p] = [...known, now];
  }
  if (Object.keys(added).length === 0) return record;
  return saveRecord(root, env, { ...record, results: { ...(record.results ?? {}), ...added } });
}
// staging's copy of the steps first, then the per-user record (round 17, row 4)
async function saveRecord(root: string, env: NodeJS.ProcessEnv, next: PendingRecord): Promise<PendingRecord> {
  const record = next;
  await writeSteps(root, next);
  await updateRecords(root, env, (all, realRoot) => {
    if (all.get(realRoot)?.id === record.id) all.set(realRoot, next);
  });
  return next;
}

// Codex IMP-1: the impeccable record an install step left, in the per-user record, before that step's checkpoint.
async function recordImpeccable(root: string, record: PendingRecord, env: NodeJS.ProcessEnv, seen: ImpeccableRecord): Promise<PendingRecord> {
  const next: PendingRecord = { ...record, impeccable: seen };
  await updateRecords(root, env, (all, realRoot) => {
    if (all.get(realRoot)?.id === record.id) all.set(realRoot, next);
  });
  return next;
}
// whether a run step is an impeccable install (impeccable.ts's installOf reads the same shape)
const impeccableInstall = (command: readonly string[]) => command[0] === 'npx' && command[1]?.startsWith('impeccable@') === true && command[2] === 'install';

// Codex A2-5: the record says its transaction finished as `entry` records it, right before the journal listing it is saved.
async function markCompleted(root: string, record: PendingRecord, env: NodeJS.ProcessEnv, entry: JournalEntry, removing?: PendingRecord['removing']): Promise<PendingRecord> {
  const next: PendingRecord = { ...record, completed: entryDigest(entry), ...(removing === undefined ? {} : { removing }) };
  await updateRecords(root, env, (all, realRoot) => {
    if (all.get(realRoot)?.id === record.id) all.set(realRoot, next);
  });
  return next;
}

// What each journaled path (and the manifest) holds right before a run step's command starts: its digest, or undefined
// when its folder leads where izzy-ds reads nothing. recordRunResults compares against it. A `record` step's path is left
// out (issue #207): the plan writes nothing there, so a change of it is never taken for the command's and rolled back.
async function resultStates(root: string, record: PendingRecord, plan: Plan): Promise<Map<string, string | null | undefined>> {
  const out = new Map<string, string | null | undefined>();
  const recorded = new Set(recordSteps(plan).map((s) => s.path));
  for (const p of Object.keys(record.results ?? {})) if (!recorded.has(p)) out.set(p, await readOrNull(root, p).then(digestOf, () => undefined));
  return out;
}

// After a run step's command exits, whatever its exit code (rounds 8 and 9): the state it left each journaled file and the
// manifest in is one the apply itself left them in, so a rollback after a later stop reverts it rather than taking it for
// the team's edit. A run killed while the command runs records nothing, so what it changed is a conflict, kept. Codex
// re-check R2-3, R3-1: only a path whose state differs from the one it had right before the command started (`before`,
// resultStates) is recorded, so an edit the team made before the command started (one izzy-ds never wrote) stays the
// team's; a path unreadable then or now records nothing (a rollback keeps it, naming the copy). Known limit (round 9, row
// 4): a change the team makes while the command runs can't be told from the command's, and counts as the apply's.
async function recordRunResults(root: string, record: PendingRecord, env: NodeJS.ProcessEnv, changes: RunChanges, step: number): Promise<PendingRecord> {
  return recordResults(root, record, env, changes.now, step);
}
// What a run step's command changed, against `before` (resultStates): each path whose state differs, and whether every
// path could be read before and after (`complete`). Review 1, L02: read once, before anything is recorded, so the
// in-process rollback knows the command's paths even when recording them fails.
interface RunChanges {
  now: [string, string | null][];
  complete: boolean;
}
// Review 1, L03: a re-launch that leaves a path as it found it is still that step's latest result there when an earlier
// attempt of the step recorded another state for it, and the state it found is the plan-time one or one an attempt of the
// step left: recordResults appends it, so a resume reads what the successful attempt left. A state it found that is
// neither (a team edit) is never recorded as the command's.
// Known limit (issue #223; design §9.6, limit 4): a manifest merged while the command runs is taken for the command's own
// change, since an install may rewrite it. Issue #234: no command has a say in the journal, so one that changed meanwhile
// shows that a checkout or a merge happened, a signal this limit did not have; nothing acts on it here.
async function runChanges(root: string, before: ReadonlyMap<string, string | null | undefined>, record: PendingRecord, step: number): Promise<RunChanges> {
  const now: [string, string | null][] = [];
  let complete = true;
  for (const [p, was] of before) {
    const is = await readOrNull(root, p).then(digestOf, () => undefined);
    if (was === undefined || is === undefined) complete = false;
    else if (is !== was) now.push([p, is]);
    else {
      const attempts = (record.byStep?.[p] ?? []).filter(([i]) => i === step).map(([, d]) => d);
      if (attempts.length > 0 && attempts.at(-1) !== is && (record.base[p] === is || attempts.includes(is))) now.push([p, is]);
    }
  }
  return { now, complete };
}

/**
 * Everything a run step checks before its command starts (Codex re-check R2-3, R3-1: none of it can fail once the command
 * is under way, so a refusal here ran nothing and records nothing as the command's): the allowlist, the plan's own walk,
 * each path argument inside the repo, and for an install the package dir and its lockfile by detection's rules
 * (assertInstallTarget: R2-5, R3-3, R3-5). Returns the launch: `recheck`, the
 * same install-target check at the launch boundary (S3-3), and `start`, which starts the command in the folder that check
 * validated and throws on a non-zero exit.
 */
// Codex re-check 3, S1-1, S2-4, S3-1, S4-1: the lockfile `plan` approved for its install, which every launch (first run and
// resume) hands to assertInstallTarget: the one `base` path no step changes whose name is a lockfile's (the planners put
// exactly the lockfile detection picked there: wire's and setup's `reads: [lockfile]`), and every digest it may hold right
// before a launch: its base digest, and each state a run step of this transaction already left it in (`results`, and
// `byStep` under a run step's index: what recordRunResults recorded once that command exited). A file step's planned
// result never counts. A plan naming none, or naming it absent, gets no install.
function approvedLockfile(plan: Plan, record: PendingRecord): ApprovedLockfile {
  const lockfile = lockfileOf(plan);
  const base = lockfile === undefined ? null : plan.base[lockfile];
  if (lockfile === undefined || base === null || base === undefined) throw new PlanError('stale', 'the plan names no lockfile for its install; plan the command again');
  const runs = new Set(plan.steps.flatMap((st, i) => (st.kind === 'run' ? [i] : [])));
  const ran = (record.byStep?.[lockfile] ?? []).filter(([i]) => runs.has(i)).map(([, d]) => d);
  const digests = [base, ...(resultsOf(record, lockfile) ?? []), ...ran].filter((d): d is string => d !== null);
  return { path: lockfile, digests: [...new Set(digests)] };
}

class NotStarted extends Error {} // a command no child was started for (issue #139)
async function prepareRun(ctx: Context, step: RunStep, record: PendingRecord): Promise<{ recheck: () => Promise<void>; start: () => Promise<void> }> {
  assertRunAllowed(step.command, ctx.compat, ctx.plan.packageManager, ctx.plan.packageDir, ctx.plan.command);
  await assertPlanAllowed(ctx.root, ctx.plan.command, [step], ctx.journal, ctx.links);
  const manager = ctx.plan.packageManager;
  const pm = manager === null ? null : PM_COMMANDS[manager];
  const [bin, flag, dir, ...rest] = step.command;
  const install = manager !== null && bin === pm!.install[0];
  // first, so a package dir that became a link is refused naming where it leads
  const approved = install ? approvedLockfile(ctx.plan, record) : null;
  const target = install ? await assertInstallTarget(ctx.root, ctx.plan.packageDir, manager, approved!) : null;
  for (const p of runPathArgs(step.command)) await resolveInside(ctx.root, p); // a path argument stays inside the repo
  // Codex review A3-3: Corepack picks pnpm or Yarn from the folder the process starts in, before the manager reads its dir
  // flag, so their `<dirFlag> <packageDir>` right after the binary becomes the folder the install starts in (the one
  // assertInstallTarget checked), without the two words; the plan, and the allowlist, keep the argv as shown. Re-check
  // R3-2: npm keeps its `--prefix <packageDir>` and starts at the root. Corepack doesn't pick npm, and npm started in a
  // workspace member without an explicit prefix works on the workspace root, rewriting its lockfile, which the plan never
  // named; with the prefix it works on the package dir alone.
  const inPackage = install && manager !== 'npm' && flag === pm!.dirFlag && dir === ctx.plan.packageDir && dir !== '.';
  const argv = inPackage ? [bin!, ...rest] : step.command;
  const cwd = inPackage ? target! : ctx.root;
  const repo = ctx.top ?? ctx.root;
  // S3-3 (cross item b/1): the runner's program lookup (PATH entries read, stat, realpath) runs here, before the recheck,
  // so nothing is awaited between the recheck's last syscall and the spawn; a plain CommandRunner (a test's) has no lookup
  // to split and is called whole at the start
  const split = splitOf(ctx.runner);
  const resolved = split === null ? null : await split.resolve(argv, { cwd, repo });
  return {
    // Codex re-check 3, S3-3: the launch boundary. Whatever ran since the checks above (the pre-run snapshot reads every
    // journaled file), the install target is checked again here; the caller starts the command right after it, with
    // nothing awaited between: a package dir swapped for a link before this check, or a lockfile that changed class, gets
    // no command (best effort against a change made during the run: design §9.6), and, as for every check here, nothing is
    // recorded as the command's
    recheck: async () => {
      if (!install) return;
      const now = await assertInstallTarget(ctx.root, ctx.plan.packageDir, manager, approved!);
      if (now !== target) throw new PlanError('stale', `packageDir ${ctx.plan.packageDir} now resolves to ${now}, not ${target!}; plan the command again`);
    },
    start: async () => {
      // the first statement: the child is forked before anything is awaited (SplitRunner.spawn)
      const outcome: CommandOutcome = await (split === null ? ctx.runner(argv, { cwd, repo }) : split.spawn(resolved!));
      const { code, stderr } = outcome;
      if (code !== 0) {
        const tail = stderr.trim().slice(-2000);
        const failure = `${step.command.join(' ')} exited with code ${code}${tail === '' ? '' : `: ${tail}`}`;
        // a lookup that found no program is an outcome already, and its spawn forks nothing
        throw (resolved !== null && !('file' in resolved)) || outcome.started === false ? new NotStarted(failure) : new Error(failure);
      }
    },
  };
}

// Writes (or, for null, removes) a file step's result. Right before it, the step's ownership is checked again with
// its folder resolved as it is now (the Note for Task 3: writeFileSafe only checks the folder didn't change since its
// own lookup, not what class it is in). Each folder it needs is checked against the record first, and, for a write, made
// and recorded when missing (checkFolders); the record as it is after that. `written`: the files the apply may have written before.
async function writeStep(ctx: Context, step: FileStep, after: Bytes | null, record: PendingRecord, env: NodeJS.ProcessEnv, written: () => readonly string[]): Promise<PendingRecord> {
  const p = stepPath(step)!;
  try {
    await assertPlanAllowed(ctx.root, ctx.plan.command, [step], ctx.journal, ctx.links);
  } catch (e) {
    const cut = await cutOff(ctx.root, [step], e);
    throw cut === null ? e : new Error(`${cut.path} ${cut.why}; ${PLAN_AGAIN}`);
  }
  if (step.kind === 'record') return record; // nothing to write; the manifest is the commit's
  // issue #224: right before the write or the delete, the path still leads to the place the plan was made for; and the change
  // is made in that place, so a link moved after this check redirects nothing
  await assertInPlace(ctx, step, p);
  const at = placeIn(step, p);
  if (after === null) {
    record = await checkFolders(ctx.root, record, env, p, at, false);
    // review 1, R08: a file is deleted only by its exact spelling on disk, every existing segment and the leaf (a folding
    // file system would otherwise unlink `skill.md` for `SKILL.md`); links are followed for the spelling only
    const walk = await walkRealPath(ctx.root, p, 'file', { throughLinks: true });
    if (walk.kind === 'refused' && walk.problem === 'spelling') throw new Error(`${p} is spelled ${walk.at} on disk; izzy-ds deletes a file only by its exact name`);
    await removeFileSafe(ctx.root, at);
    return record;
  }
  record = await checkFolders(ctx.root, record, env, p, at, true, written);
  await writeFileSafe(ctx.root, at, after, { temp: tempNameFor(record.id, 'file', p) });
  await ownLikeFolder(ctx.root, at);
  return record;
}

// The first of `steps` whose path runs through a link nothing can follow, when `e` is the refusal to resolve a path: the walk
// that threw it names a path and no link.
async function cutOff(root: string, steps: readonly ApplyStep[], e: unknown): Promise<Refusal | null> {
  if (!(e instanceof UnsafePathError)) return null;
  for (const step of steps.filter(isPlaced)) {
    const link = await unresolvedLink(root, step.path);
    if (link !== null) return { path: step.path, why: `${throughUnresolved(link)} now` };
  }
  return null;
}

async function assertInPlace(ctx: Context, step: ApplyStep, p: string): Promise<void> {
  const why = await moved(ctx.root, step, ctx.realRoot);
  if (why !== null) throw new Error(`${p} ${why}; ${PLAN_AGAIN}`);
}

async function context(root: string, plan: Plan, journal: Journal, opts?: Partial<ApplyOptions>): Promise<Context> {
  return {
    root,
    realRoot: await resolveInside(root, '.'),
    plan,
    journal,
    links: await readAgentLinks(root, { packageDir: plan.packageDir }),
    compat: await loadCompat(),
    runner: opts?.runner ?? createRunner(opts?.pkgRoot),
  };
}

// ---- the transaction ------------------------------------------------------------------------------------------------

/**
 * Starts `plan`'s transaction: copies every touched file that exists to `backupPath(plan.digest, path)` (each one
 * still at its plan-time digest, else PlanError('stale')), records the transaction per user (`pendingRecordPath`, keyed
 * by the repo's real path) and then in the journal's `pending`. Exported for the crash tests; applyPlan calls it.
 */
export async function beginTransaction(root: string, plan: Plan, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  await withCli(root, undefined, async () => void (await withApplyLock(await realpath(root), env, async () => startTransaction(root, plan, env, await readJournal(root)), undefined, reservedClaim(root, env))));
}

// beginTransaction under a lock the caller holds: the staging folder is removed only once the lock is taken, so a
// concurrent apply's copies are never deleted (review I-4). `was` (issue #234): the journal its caller decided on; its digest
// is what the record holds and what `pending` is saved over, so one changed since that reading makes the begin fail.
async function startTransaction(root: string, plan: Plan, env: NodeJS.ProcessEnv, was: JournalOnDisk): Promise<JournalOnDisk> {
  const { journal } = was;
  if (journal.pending) throw new PlanError('pending', `an apply is already pending (${journal.pending.id}); run ${cli()} apply to finish it or ${cli()} apply --rollback`);
  // a fresh transaction never starts over a rollback stopped in its clean-up (round 11, row 3)
  const leftover = await recordNow(root, env);
  if (leftover !== null && isMarked(leftover)) throw rollbackUnfinished(leftover.id);
  // the versions a rollback kept are the team's to delete, never written over by this plan's copies (round 8, row 2). Round
  // 17, row 7: a folder --adopt listed and kept, with no rollback, is named as that
  if (await isKept(root, plan.digest)) {
    const note = await readTextSafe(root, keptMarker(plan.digest)).catch(() => '');
    const what = note.startsWith(KEPT_BY_ROLLBACK)
      ? 'holds the versions from before an earlier apply of this plan, which a rollback kept'
      : "holds the copies from before an earlier apply of this plan that izzy-ds couldn't roll back, so it listed them and kept the folder (kept.txt says why)";
    throw new PlanError('invalid', `${stagingDir(plan.digest)} ${what}; delete it once you no longer need them, then apply again`);
  }
  // temp files an earlier run left (round 2, M-1); no staging folder: none is this run's yet (round 14, row 4)
  await sweepState(root, null, [], env);
  // Codex A2-6: the staging folder is reserved fresh. One already at this plan's name is no run's this one can trust (no
  // record of this user's claims it, no owner.json makes it this run's): it may hold the only copies of an apply whose
  // record is lost, so it is never written into, and a begin that fails never removes it (beginFailed removes only the
  // folder this run made, which this check makes the only one there can be under the apply lock)
  if (await stagingExists(root, plan.digest)) throw new PlanError('pending', stagingTaken(plan.digest));
  const real: [string, { dir: string; dev: string | null; ino: string | null; birth: string }][] = [];
  const segments = new Map<string, SegmentId>();
  // issue #224: where the plan's steps write below a link; a path no step writes (one a command may) has none in the plan
  const planned = new Map(plan.steps.filter(isPlaced).map((st) => [st.path, st.real]));
  const places: [string, string][] = [];
  for (const p of Object.keys(plan.base)) {
    const { place, at } = await placeAt(root, p);
    real.push([p, place]);
    if (await symlinkOnPath(root, p)) places.push([p, (planned.get(p) ?? at).split('/').slice(0, -1).join('/') || '.']);
    if (place.dev === null) for (const [rel, id] of await segmentIds(root, p)) segments.set(rel, id);
  }
  // every file as the plan saw it, read before anything is written (a stale plan writes nothing), with its mode for its copy
  const base: [string, string | null][] = [];
  const initial = new Map<string, Bytes | null>();
  const modes = new Map<string, number>();
  for (const [p, want] of Object.entries(plan.base)) {
    const data = await readOrNull(root, p);
    if (digestOf(data) !== want) throw stale(p, 'changed after the plan was made');
    base.push([p, want]);
    initial.set(p, data);
    if (data !== null) modes.set(p, ((await lstat(path.join(await resolveInside(root, '.'), ...p.split('/'))).catch(() => null))?.mode ?? 0o644) & 0o777);
  }
  const backups: [string, string | null][] = Object.entries(plan.base).map(([p]) => [p, initial.get(p) === null ? null : backupPath(plan.digest, p)]);
  // rounds 7 and 8: every state the apply itself leaves each path in: as it is now, then after each step (the content
  // guard, and a rollback after a stop telling the team's edits apart), and the manifest before and after the apply
  const results = new Map<string, Set<string | null>>();
  const add = (p: string, d: string | null) => results.set(p, (results.get(p) ?? new Set()).add(d));
  for (const [p, want] of Object.entries(plan.base)) add(p, want);
  // Codex re-check 3, S2-2: each file step's planned result under its step index (byStep), never in `results`: it is the
  // apply's own only once the checkpoint shows that step begun (ownStates). The manifest the apply saves is recorded
  // right before its save (recordResults), so only its begin-time state is listed here
  const byStep: Record<string, [number, string | null][]> = {};
  const final = new Map<string, Bytes | null>();
  for (const [i, e] of expectations(plan, initial).entries()) {
    if (e === null) continue;
    (byStep[e.path] ??= []).push([i, digestOf(e.after)]);
    final.set(e.path, e.after);
  }
  const manifest = await readOrNull(root, MANIFEST_PATH);
  if (manifest !== null) modes.set(MANIFEST_PATH, ((await lstat(path.join(await resolveInside(root, '.'), ...MANIFEST_PATH.split('/'))).catch(() => null))?.mode ?? 0o644) & 0o777);
  add(MANIFEST_PATH, digestOf(manifest));
  // the manifest the commit saves (with no run step's change; one with it is recorded before its save) is the result of
  // the commit, the step after the last: begun once every step is checkpointed done
  byStep[MANIFEST_PATH] = [[plan.steps.length, sha256(manifestText(manifestAfter(parseManifest(manifest === null ? null : text(manifest)), plan, final, plan.kitVersion)))]];
  const startedAt = new Date().toISOString();
  const record: PendingRecord = {
    id: plan.digest,
    startedAt,
    backups: Object.fromEntries(backups),
    base: Object.fromEntries(base),
    manifest: digestOf(manifest),
    folders: await missingFolders(root, Object.keys(plan.base)),
    real: Object.fromEntries(real),
    segments: Object.fromEntries(segments),
    ...(places.length === 0 ? {} : { places: Object.fromEntries(places) }),
    kit: plan.steps.flatMap((st) => (st.kind === 'create' && st.owner === 'kit' ? [st.path] : [])),
    journal: was.digest,
    results: Object.fromEntries([...results].map(([p, ds]) => [p, [...ds]])),
    byStep,
    runs: plan.steps.flatMap((st, i) => (st.kind === 'run' ? [i] : [])),
    modes: Object.fromEntries(modes),
    marksCompletion: true,
    reservesStaging: true,
    reads: readsOf(plan),
  };
  // Round 14, row 4: the per-user record first, before any staging folder exists, so every one this run makes is claimed
  // by its record, which a sweep alone trusts (a stop before the copies are all made leaves a record whose files are as the
  // plan saw them: --rollback restores nothing and finishes); re-check 3, S2-1: then the folder, and the record again with
  // its identity. Then who begins it (round 13, row 1(a); round 14, row 3: with its name and gid) in owner.json, before any
  // copy, then the copies, then the journal's `pending`, the same owner in it.
  const reserved: Reserved = {};
  try {
    return await begin(root, plan, env, was, record, backups, initial, modes, manifest, startedAt, reserved);
  } catch (e) {
    if (e instanceof PlanError || e instanceof ApplyError) throw e;
    throw await beginFailed(root, plan.digest, env, e, reserved.made);
  }
}

// Codex re-check R2-2: the staging folder this begin made, as mkdir made it (exclusively: a folder already at its name,
// put there after the check above, is never taken for this run's), and the check each begin write and the failure
// clean-up make that the folder there is still that one.
interface Reserved {
  made?: FolderIdentity;
}
async function stillReserved(root: string, id: string, made: FolderIdentity): Promise<boolean> {
  const st = await lstat(path.join(await resolveInside(root, '.'), ...stagingDir(id).split('/')), { bigint: true }).catch(() => null);
  return st !== null && st.isDirectory() && st.dev === made.dev && st.ino === made.ino && (made.birth === 0n || st.birthtimeNs === made.birth);
}
const notReserved = (id: string) =>
  new Error(`${stagingDir(id)} is no longer the folder this apply made for its copies; izzy-ds wrote nothing more into it and leaves it as it is`);
// Makes `.izzy-ds/staging/<hex>` for this begin, each missing level above it first (one there already is used: those
// two are izzy-ds's own folders, checked real by assertStagingReal), the last one exclusively.
async function reserveStaging(root: string, id: string, reserved: Reserved): Promise<void> {
  await assertStagingReal(root, id);
  const segments = stagingDir(id).split('/');
  for (let i = 1; i < segments.length; i++) {
    await mkdirSafe(root, segments.slice(0, i).join('/')).catch((e: unknown) => {
      if (codeOf(e) !== 'EEXIST') throw e;
    });
  }
  try {
    reserved.made = await mkdirSafe(root, stagingDir(id));
  } catch (e) {
    if (codeOf(e) !== 'EEXIST') throw e;
    throw new PlanError('pending', stagingTaken(id));
  }
  await ownPathLikeFolder(root, stagingDir(id));
}
const stagingTaken = (id: string) =>
  `${stagingDir(id)} already exists, and no apply izzy-ds can finish claims it: it may hold the only copies from before an earlier apply of this plan, so izzy-ds changed nothing; ` +
  `run ${cli()} apply --rollback --adopt to list it, or move it out of the repo once you no longer need it, then apply again`;

// PR #21 review: a plain I/O failure while the transaction begins (ENOSPC or EDQUOT on a copy, EROFS, EACCES) changed nothing
// in the repo: begin writes only the per-user record, staging and, last, the journal's `pending`. While that `pending` isn't
// saved, the run undoes its own begin (its staging folder, then its record), so nothing is left pending and the plan can be
// applied again once the cause is fixed. Otherwise, or when the undo fails too, it names the rollback, which finishes it.
// Codex A2-6, re-check R2-2: the staging folder removed is only the one this run made (`made`, reserveStaging), still that
// folder by its identity; none made yet, or another one there at the identity check (one moved in before it), is left as
// it is (best effort against a change made during the run: design §9.6).
async function beginFailed(root: string, id: string, env: NodeJS.ProcessEnv, e: unknown, made: FolderIdentity | undefined): Promise<ApplyError> {
  const failed = `starting the apply failed: ${messageOf(e)}; nothing in the repo was changed`;
  const none = { stepIndex: null, restored: [], ran: [] };
  try {
    if ((await loadJournal(root)).pending?.id !== id) {
      if (made !== undefined && (await stillReserved(root, id, made))) await removeStagingDir(root, id);
      await dropPrivateCheckpoint(root, id, env);
      await updateRecords(root, env, (all, realRoot) => {
        if (all.get(realRoot)?.id === id) all.delete(realRoot);
      });
      return new ApplyError(`${failed} and nothing is pending: fix what made it fail, then apply the plan again`, none);
    }
  } catch {
    // the undo failed too: the rollback finishes it
  }
  return new ApplyError(`${failed}; run ${cli()} apply --rollback`, none);
}

// startTransaction's writes, in order: the per-user record, the staging folder, the record again with its identity (S2-1),
// owner.json, the steps copy, the copies, then the journal's `pending`.
async function begin(
  root: string,
  plan: Plan,
  env: NodeJS.ProcessEnv,
  was: JournalOnDisk,
  record: PendingRecord,
  backups: [string, string | null][],
  initial: Map<string, Bytes | null>,
  modes: Map<string, number>,
  manifest: Bytes | null,
  startedAt: string,
  reserved: Reserved,
): Promise<JournalOnDisk> {
  // Round 14, row 4: the record first (`reservesStaging`, no folder yet), so its own --rollback can always sweep what this
  // begin makes. Codex re-check 3, S2-1: then the staging folder, exclusively, and the record again with that folder's
  // identity (`staging`), before anything is written into it. A stop between the two record writes leaves a record that
  // holds only an empty folder at its name (stagingHeld): one moved in there, copies and all, is never read or removed.
  // S1-3: from the folder's making to owner.json, a planner with another per-user folder sees a staging folder no owner.json
  // claims, and refuses over it (pendingHere, planning).
  // S1-3, T1-5: the checkout claim names the digest from before that first record write until the journal's `pending` is
  // saved, so a stop in between leaves the transaction named in the checkout too (reservedClaim)
  const realRoot = await realpath(root);
  await setClaimReserving(realRoot, { digest: plan.digest, stateDir: await realpath(userStateDir(env)) });
  await updateRecords(root, env, (all, realRoot) => void all.set(realRoot, record));
  try {
    await reserveStaging(root, plan.digest, reserved);
  } catch (e) {
    // nothing of this run's is in staging: its record goes, so it claims no folder it never made
    await updateRecords(root, env, (all, realRoot) => {
      if (all.get(realRoot)?.id === plan.digest) all.delete(realRoot);
    });
    await setClaimReserving(realRoot, null);
    throw e;
  }
  // Codex re-check 4, T1-5: the claim keeps naming the digest until the journal's `pending` is saved (below), on every
  // platform: on Windows no owner.json names the staging folder and pendingHere doesn't look at staging, so a stop after
  // the folder exists and before the journal save must still leave the transaction named in the checkout
  const made = reserved.made!;
  const held: PendingRecord = { ...record, staging: folderIdOf({ dev: made.dev, ino: made.ino, birthtimeNs: made.birth }) };
  if (!(await stillReserved(root, plan.digest, made))) throw notReserved(plan.digest);
  await updateRecords(root, env, (all, realRoot) => {
    if (all.get(realRoot)?.id === plan.digest) all.set(realRoot, held);
  });
  const copy = async (write: () => Promise<unknown>) => {
    if (!(await stillReserved(root, plan.digest, made))) throw notReserved(plan.digest);
    await write();
  };
  const me = await whoAmI(env);
  const name = me === null ? undefined : myName();
  const owner =
    me === null || me.stateDir === null
      ? null
      : {
          uid: me.uid,
          stateDir: me.stateDir,
          ...(me.stateId === null ? {} : { stateId: me.stateId }),
          ...(name === undefined ? {} : { user: name }),
          ...(process.getgid ? { gid: process.getgid() } : {}),
        };
  if (owner !== null) {
    await copy(() => writeCopy(root, plan.digest, '.izzy-ds/owner.json', bytes(ownerJson(plan.digest, owner)), 'state'));
  }
  // round 16: staging's copy of the steps, before any step, so --adopt (and this owner, its journal lost) can roll it back
  await copy(() => writeSteps(root, held));
  for (const [p, to] of backups) if (to !== null) await copy(() => writeCopy(root, plan.digest, p, initial.get(p)!, modes.get(p)));
  if (manifest !== null) await copy(() => writeCopy(root, plan.digest, MANIFEST_PATH, manifest, modes.get(MANIFEST_PATH)));
  // issue #234: a remove deletes the journal, so its resume needs the entries it was drafted for (coversJournal). One that
  // changed since `was` makes the write below fail, so what is copied here is what the record's digest is of
  const before = plan.command === 'remove' ? await readOrNull(root, JOURNAL_PATH) : null;
  if (before !== null) await copy(() => writeCopy(root, plan.digest, JOURNAL_PATH, before, 'state'));
  if (!(await stillReserved(root, plan.digest, made))) throw notReserved(plan.digest);
  const begun = await writeJournal(root, { ...was.journal, pending: { id: plan.digest, startedAt, done: [], backups: record.backups, ...(owner ?? {}) } }, plan.digest, was);
  await setClaimReserving(realRoot, null); // the journal's `pending` now names it
  return begun;
}

/**
 * Applies step `index` of `plan` as applyPlan does, without recording it done: for the crash tests, which call it
 * between beginTransaction and applyPlan to stand in for a run killed before its journal save.
 */
export async function applyStepAt(root: string, plan: Plan, index: number, opts?: ApplyOptions): Promise<void> {
  await withCli(root, opts?.pkgRoot, () => stepAt(root, plan, index, opts));
}
async function stepAt(root: string, plan: Plan, index: number, opts?: ApplyOptions): Promise<void> {
  const step = plan.steps[index];
  if (step === undefined) throw new RangeError(`the plan has no step ${index}`);
  const env = opts?.env ?? process.env;
  await withApplyLock(await realpath(root), env, async () => {
    const journal = await loadJournal(root);
    if (journal.pending === null) throw new PlanError('pending', 'applyStepAt runs a step of a pending transaction; call beginTransaction first');
    const record = await recordOf(root, journal.pending, env);
    // the checkpoint a real run has when it writes step `index`: every step before it done (applyPlan writes it after each
    // step), and this one named as being written, so its result is the apply's own (ownStates)
    const cp = await readCheckpoint(root, record.id, plan.steps.length, env);
    if ((cp?.done ?? 0) <= index) await writeProgress(root, record.id, { done: Math.max(cp?.done ?? 0, index), writing: index, skipped: cp?.skipped ?? [] }, env);
    const ctx = await context(root, plan, journal, opts);
    if (step.kind === 'run') {
      ctx.top = await assertNoCommittedNodeModules(root, step.command);
      const launch = await prepareRun(ctx, step, record);
      await launch.recheck();
      return launch.start();
    }
    await writeStep(ctx, step, stepResult(step, await readOrNull(root, stepPath(step)!), index), record, env, () => (cp?.writing === index ? [stepPath(step)!] : []));
  }, undefined, reservedClaim(root, env));
}

/**
 * Rolls back the journal's pending transaction from its staged copies, when this machine started it (otherwise
 * PlanError('pending'), and nothing changes), and clears it. The restored paths; [] when nothing is pending.
 */
export async function rollbackPending(root: string, env: NodeJS.ProcessEnv = process.env, opts: Pick<ApplyOptions, 'note' | 'left' | 'report' | 'reportMs' | 'pkgRoot'> = {}): Promise<string[]> {
  return withCli(root, opts.pkgRoot, () => notes.run({ seen: new Set(), note: opts.note, left: opts.left, report: opts.report, reportMs: opts.reportMs }, () => rollbackRun(root, env)));
}
async function rollbackRun(root: string, env: NodeJS.ProcessEnv, finishing: 'rollback' | 'adopt' = 'rollback'): Promise<string[]> {
  await assertMayRun(root, env); // rounds 11 and 12: before the lock, which is a write too
  // round 17: a run that finished its own transaction says what is still pending here, with its way out (another
  // transaction's staging folder, its record lost), so the person is never left with a finished run and a pending one unsaid
  const stillPending = async (inJournal: boolean) => {
    const left = await pendingHere(root, env).catch(() => null);
    if (left !== null && 'other' in left && left.own === undefined && (!inJournal || left.subject === 'journal')) noteOnce(left.other.message);
    if (left !== null && 'mine' in left && left.held === 'journal' && left.lost !== undefined) noteOnce(left.lost.message); // no uid
  };
  const restored = await withApplyLock(await realpath(root), env, () => rollbackLocked(root, env), undefined, reservedClaim(root, env, finishing)).catch(async (e: unknown) => {
    // issue #234: one that finished and named what it kept too, when the journal it kept names someone else's as pending
    if (e instanceof ApplyError || e instanceof Listed) await stillPending(true);
    throw e;
  });
  await stillPending(false);
  return restored;
}

/**
 * Round 16: `izzy-ds apply --rollback --adopt`, the way out where a transaction's record is lost (`lost`: this uid's, its
 * record no longer holding it, its folder gone, replaced or refused), or its starter can't be reached here (`other`
 * unreachable: a container's root on Docker Desktop, another machine), or its record can't be read (`unreadable`). Before
 * any write: what is pending, as rule 1(b) decides it (a starter that can be reached finishes it itself: that refusal is
 * given again; round 17, row 3: so does a transaction root began where rule (a) lets root work, which root takes over); no
 * live run holding the lock in the recorded folder, where its uid may use it (round 17, row 9: one this run can't check
 * refuses, naming the folder and the uid that can read it), nor this run's; root's rule (a), with no exception; mayUse on
 * this run's own per-user folder; round 11's ownership pre-check before a takeover.
 *
 * Round 17, row 5: it takes over only staging's copy of the steps that is tied to a run: izzy-ds's own (readSteps), of the
 * journal's `pending` (its id and backups exactly the journal's), in a folder no other uid could have written. That copy is
 * written into this run's own record, which takes the transaction over (round 17, row 2: a record of another transaction
 * the journal doesn't name is displaced, its staging folder kept and reported), and the rollback runs as any --rollback
 * (rollbackLocked, under this run's lock): team edits kept and listed, no link followed, a missing or changed copy kept and
 * listed, a path the copy lists no state for kept and listed, the kept list recorded before the journal is cleared.
 * Anything else is listed, never taken over (rows 1, 5 and 8): each copy named with its path, the folder marked kept where
 * this run may write in it, and the journal's `pending` ended (keepUntied); a staging folder the journal doesn't name is
 * listed and kept the same way (listUntied). Round 17, row 6: under the lock, what is pending is read again, and a
 * transaction another run finished meanwhile is said so, with nothing written. Already this run's: the rollback, as it is.
 * Nothing pending: as --rollback. The restored paths.
 */
export async function adoptPending(root: string, env: NodeJS.ProcessEnv = process.env, opts: Pick<ApplyOptions, 'note' | 'left' | 'report' | 'reportMs' | 'pkgRoot'> = {}): Promise<string[]> {
  return withCli(root, opts.pkgRoot, () => notes.run({ seen: new Set(), note: opts.note, left: opts.left, report: opts.report, reportMs: opts.reportMs }, async () => {
    const found = await pendingHere(root, env);
    const me = await whoAmI(env);
    let target: { ids: string[]; journal: boolean; owner?: Owner | undefined };
    // issue #234: this user's own stopped apply first, as --rollback does it, which then says what is still pending and its way
    // out: the other is never taken over in its place
    if (found !== null && 'other' in found && found.own !== undefined) return rollbackRun(root, env);
    if (found !== null && 'mine' in found) {
      // this run's own, unless the journal's `pending` records no starter (from before round 13) and no record holds it
      if (found.held === 'record' || (await recordHere(root, env)).record?.id === found.mine) return rollbackRun(root, env);
      target = { ids: [found.mine], journal: found.held === 'journal' };
    } else if (found !== null) {
      const d = found.decision;
      if (d === undefined || found.id === undefined || (d.kind === 'other' && d.reachable)) throw found.other; // its starter can finish it
      // round 17, row 3: root's transaction in a checkout rule (a) lets root work in is root's to take over (its way out says so)
      if (me !== null && me.uid !== 0 && found.owner?.uid === 0 && (await rootMayWork(root))) throw found.other;
      target = { ids: [found.id], journal: found.subject === 'journal', owner: found.owner };
    } else {
      const ids = await unclaimedStagings(root);
      // nothing pending here; a dead claim naming a begin that stopped before its staging folder is taken over (S1-3)
      if (ids.length === 0) return rollbackRun(root, env, 'adopt');
      target = { ids, journal: false };
    }
    const realRoot = await realpath(root);
    // no live run of its starter holds the lock in the recorded folder, where that folder is one its uid may use (round 16,
    // row 3: nothing in a folder mayUse refuses is ever named); round 17, row 9: one this run can't look into refuses
    const owner = target.owner;
    if (owner?.stateDir !== undefined && (await refusedFor(owner.stateDir, owner.uid)) === null) await recordedLockFree(realRoot, { ...owner, stateDir: owner.stateDir }, me, env);
    await assertNotApplying(realRoot, env);
    const uid = process.platform === 'win32' ? undefined : process.getuid?.();
    const takeover = target.journal && 'record' in (await tiedSteps(root, target.ids[0]!));
    // round 18 (finding 1): both ways --adopt goes end the journal's pending in `.izzy-ds`; checked before anything is written
    if (uid !== undefined && uid !== 0) await assertStateWritable(root, target.ids[0]!, owner, me, env, uid);
    if (uid !== undefined) {
      // a takeover writes the repo: everything it writes must be this user's (round 11); a listing only ends the journal's
      // `pending` and marks the folder kept, under the gate of row 1 (the lock, mayUse, root's rule), and never names a chown
      if (takeover) await assertMayWrite(root, env, uid);
      else {
        await assertRootMayStart(realRoot, env, uid);
        await mayUse(env, process.platform, uid);
      }
    }
    return withApplyLock(realRoot, env, async () => {
      await assertStateFilesReal(root);
      const disk = await journalOrWayOut(root); // round 18, finding 6: its way out, as --rollback names it
      const { journal } = disk;
      if (target.journal) {
        const id = target.ids[0]!;
        // row 6: another run finished it meanwhile (its own --adopt, or its owner's --rollback): nothing is written
        if (journal.pending?.id !== id) return finishedMeanwhile([id]);
        if ((await recordNow(root, env))?.id === id) return rollbackLocked(root, env); // this user's own by now
        const steps = await tiedSteps(root, id);
        if (!('record' in steps)) throw await keepUntied(root, env, disk, steps.why);
        if (uid !== undefined && !takeover) await assertOwnState(root, env); // tied by now: round 11's pre-check too
        const displaced = await displace(root, env, id);
        const record: PendingRecord = { ...steps.record, ...(displaced === null ? {} : { displaced: [displaced] }) };
        await updateRecords(root, env, (all, key) => void all.set(key, record));
        return rollbackLocked(root, env);
      }
      const still: string[] = [];
      for (const id of target.ids) if (await listable(root, journal, id, env)) still.push(id);
      if (still.length === 0) return finishedMeanwhile(target.ids);
      throw await listUntied(root, still, target.ids.length === 1 && owner !== undefined ? STAGING_ONLY : UNCLAIMED_ONLY);
    }, undefined, reservedClaim(root, env, 'adopt'));
  }));
}

// Round 18 (finding 1): `.izzy-ds`, where --adopt writes the journal (its temp file, renamed into place), writable by this
// run, checked before the lock and before this run's record is written, so a listing never stops on a raw EACCES with its
// record already saying `listed`. Another uid's `.izzy-ds` holding that uid's transaction: that uid's own --adopt (as the
// uid, with its recorded folder's parent where that uid may use it), never a chown (rule 1(d)); this user's own, not
// writable: the chmod; any other: round 11's ownership pre-check (the chown, for this user's own transaction or none).
async function assertStateWritable(root: string, id: string, owner: Owner | undefined, me: Me | null, env: NodeJS.ProcessEnv, uid: number): Promise<void> {
  const state = path.join(await realpath(root), '.izzy-ds');
  const st = await lstat(state).catch(() => null);
  if (st === null || !st.isDirectory()) return;
  if (await access(state, constants.W_OK | constants.X_OK).then(() => true, () => false)) return;
  if (owner !== undefined && owner.uid !== uid && st.uid === owner.uid && me !== null) {
    const who = owner.uid === 0 ? 'root' : `uid ${owner.uid}`;
    const as = await asOwner(owner, me, env);
    const dir = owner.stateDir;
    const parent = dir !== undefined && (await refusedFor(dir, owner.uid)) === null ? shellWord(path.dirname(dir)) : null;
    const run =
      as === null
        ? `run ${cliAs(null)} apply --rollback --adopt as uid ${owner.uid}${parent === null ? '' : `, with XDG_CONFIG_HOME=${parent}`}`
        : `run ${as}${parent === null ? '' : `env XDG_CONFIG_HOME=${parent} `}${cliAs(as)} apply --rollback --adopt`;
    throw new PlanError(
      'pending',
      `the apply ${id} that ${who} began is pending here, and .izzy-ds belongs to ${who}, so uid ${uid} can't end it or take it over, and nothing was ` +
        `changed: ${run}`,
    );
  }
  await assertOwnState(root, env);
  throw new PlanError('ownership', `.izzy-ds can't be written by uid ${uid}, so --adopt could change nothing: make it writable again (chmod u+rwx ${shellWord(state)}), then run the command again`);
}

// Round 17, row 6: what --adopt says when, under the lock, it finds the transaction no longer pending: another run (its own
// --adopt, or its owner's --rollback) finished it meanwhile, so it writes nothing.
function finishedMeanwhile(ids: readonly string[]): string[] {
  for (const id of ids) noteOnce(`another izzy-ds run finished the apply ${id} meanwhile; nothing was changed`);
  return [];
}
// Round 17, row 5: staging's copy of the steps that --adopt may take over for the journal's `pending` transaction `id`: in a
// folder no other uid could have written, izzy-ds's own (readSteps), and tied to the journal (its backups exactly the
// journal's `pending.backups`, its start time `pending`'s); otherwise why not, as the listing says it.
async function tiedSteps(root: string, id: string): Promise<{ record: PendingRecord } | { why: string }> {
  const pending = (await loadJournal(root).catch(() => null))?.pending ?? null;
  if (pending === null || pending.id !== id) return { why: STAGING_ONLY };
  const unsafe = await stagingUnsafe(root, id);
  if (unsafe !== null) return { why: `in a folder another uid could have written (${unsafe})` };
  const record = await readSteps(root, id);
  if (record === null) return { why: NO_STEPS };
  // issue #234: the same attempt too: a plan applied twice has one id and one folder for its copies, and its time tells them apart
  if (record.startedAt !== pending.startedAt || prettyJson(record.backups) !== prettyJson(pending.backups)) return { why: "whose record of its steps doesn't match the journal's" };
  return { record };
}
const NO_STEPS = 'but no record of its steps';
const STAGING_ONLY = "that the journal doesn't record as pending";
const UNCLAIMED_ONLY = "that no record of this user's claims and the journal doesn't record as pending";
// Round 17, row 9: the recorded folder's lock, checked before --adopt takes anything over: a live run there refuses; a lock
// this run can't look at (the folder, or the lock's owner record, can't be read) refuses too, naming the folder and the uid
// that can read it.
async function recordedLockFree(realRoot: string, owner: Owner & { stateDir: string }, me: Me | null, env: NodeJS.ProcessEnv): Promise<void> {
  const xdg = { XDG_CONFIG_HOME: path.dirname(owner.stateDir) };
  const lock = applyLockPath(realRoot, xdg);
  const st = await lstat(lock).then(
    (s) => s,
    (e: unknown) => codeOf(e),
  );
  let checked = typeof st !== 'string' || st === 'ENOENT' || st === 'ENOTDIR';
  if (typeof st !== 'string' && st.isDirectory()) {
    const inside = await lstat(path.join(lock, 'owner.json')).then(
      () => null,
      (e: unknown) => codeOf(e),
    );
    if (inside !== null && inside !== 'ENOENT') checked = false;
  }
  if (!checked) throw await lockUnchecked(owner, me, env);
  await assertNotApplying(realRoot, xdg);
}
async function lockUnchecked(owner: Owner & { stateDir: string }, me: Me | null, env: NodeJS.ProcessEnv): Promise<PlanError> {
  const who = owner.uid === 0 ? 'root' : `uid ${owner.uid}`;
  const head =
    `izzy-ds can't tell whether a run of ${who} holds this repo's apply lock in ${owner.stateDir}, which uid ${me?.uid ?? '?'} can't read, ` +
    'so it took nothing over and nothing was changed: ';
  if (me !== null && owner.uid === me.uid) {
    return new PlanError('pending', `${head}make it readable again (chmod u+rwx ${shellWord(await blockedOn(owner.stateDir))}), then run ${await selfPrefix(me, env).then((self) => `${self}${cliAs(self)}`)} apply --rollback`);
  }
  const as = me === null ? null : await asOwner(owner, me, env);
  const xdg = shellWord(path.dirname(owner.stateDir));
  return new PlanError(
    'pending',
    `${head}${as === null ? `run ${cliAs(null)} apply --rollback --adopt as uid ${owner.uid}, with XDG_CONFIG_HOME=${xdg}` : `run ${as}env XDG_CONFIG_HOME=${xdg} ${cliAs(as)} apply --rollback --adopt`}`,
  );
}
// Whether this run may mark a staging folder kept: a real folder (no link on its way), and its `<hex>` folder and that
// folder's `.izzy-ds` this uid's own (root may write in any, and gives what it writes the folder's owner).
async function canKeep(root: string, id: string): Promise<boolean> {
  const uid = process.platform === 'win32' ? undefined : process.getuid?.();
  try {
    await assertStagingReal(root, id);
  } catch {
    return false;
  }
  const realRoot = await resolveInside(root, '.');
  for (const rel of [stagingDir(id), backupPath(id, '.izzy-ds')]) {
    const st = await lstat(path.join(realRoot, ...rel.split('/'))).catch(() => null);
    if (st === null) {
      if (rel === stagingDir(id)) return false;
      continue;
    }
    if (st.isSymbolicLink() || !st.isDirectory() || (uid !== undefined && uid !== 0 && st.uid !== uid)) return false;
  }
  return true;
}
async function markKept(root: string, id: string, text: string): Promise<void> {
  await writeFileSafe(root, keptMarker(id), `${text}\n`, { temp: tempNameFor(id, 'file', keptMarker(id)) });
  await ownPathLikeFolder(root, keptMarker(id));
}
// The copies a staging folder holds, as a listing says them.
async function copyList(root: string, id: string): Promise<string> {
  const copies = Object.entries(await copiesIn(await resolveInside(root, '.'), id)).map(([p, c]) => `${c} is ${p}'s version from before the apply`);
  return copies.length === 0 ? 'it holds none' : copies.join('; ');
}
// Round 17, row 2: this user's record of another transaction for this repo, which the journal doesn't name, when --adopt
// takes the journal's over. The journal is the repo's truth, one pending transaction at a time, so that one is moved to the
// kept list: its staging folder is marked kept where this run may write in it (never deleted; and no record claims it, so no
// run sweeps it), and it is reported with what --adopt keeps. Null when the record holds no other.
// That other one is over (issue #234: this user's own unfinished apply is rolled back first), so its own list has nothing to say.
async function displace(root: string, env: NodeJS.ProcessEnv, taken: string): Promise<Kept | null> {
  const there = await recordNow(root, env);
  if (there === null || there.id === taken) return null;
  const folder = stagingDir(there.id);
  const exists = await stagingExists(root, there.id);
  const why =
    `this user's izzy-ds recorded another apply here (${there.id}), which the journal doesn't name, so izzy-ds took over the journal's (${taken}) ` +
    (exists ? 'and keeps this folder, never deleting it' : "and this folder isn't here");
  if (exists && !(await isKept(root, there.id)) && (await canKeep(root, there.id))) await markKept(root, there.id, `${folder}: ${why}`);
  return { path: folder, why, copy: null };
}
// Rounds 17, rows 1 and 8: the journal's `pending` transaction, with no copy of its steps --adopt may take over (none, not
// izzy-ds's, not tied to the journal, in a folder another uid could have written), or a journal whose backups aren't the
// recorded ones. Under the gate (the lock, mayUse, root's rule): nothing is restored; each copy is named with its path, or,
// with the staging folder gone, each path the journal's `pending.backups` lists (nothing is made again); the folder is
// marked kept where this run may write in it (kept.txt, the same text), so it is never swept; then, as a rollback's kept
// list, the listing is written to this run's own record (`listed`), the journal's `pending` ended, and the record dropped
// (finishListed): a stop anywhere in that is finished by the next --rollback, which says the same. A staging folder that is
// a link or a file names its own way out first (remove it), with nothing written.
async function keepUntied(root: string, env: NodeJS.ProcessEnv, was: JournalOnDisk, why: string): Promise<PlanError> {
  const pending = was.journal.pending!;
  const id = pending.id;
  await assertStagingReal(root, id);
  const exists = await stagingExists(root, id);
  const displaced = await displace(root, env, id);
  // issue #251: this transaction's own record is replaced below, and no rollback has said the entries of its list
  const there = await recordNow(root, env);
  const unsaid = there?.id === id ? (there.displaced ?? []) : [];
  let text: string;
  if (!exists) {
    text =
      `the copies izzy-ds made before the apply (${id}) are gone (${stagingDir(id)} isn't here), so izzy-ds can't tell these files from team edits, and ` +
      `restored nothing: ${Object.keys(pending.backups).sort().join(', ')}; izzy-ds no longer counts it as pending`;
  } else {
    const head = `${stagingDir(id)} holds copies from an apply (${id}) ${why}, so izzy-ds can't tell these files from team edits, and restored nothing: ${await copyList(root, id)}; `;
    if (await canKeep(root, id)) {
      text = `${head}izzy-ds keeps this folder, never deletes it, and no longer counts it as pending`;
      await markKept(root, id, text);
    } else text = `${head}izzy-ds never takes this folder over or deletes it, and no longer counts the apply as pending`;
  }
  for (const d of [...(displaced === null ? [] : [displaced]), ...unsaid]) text = `${text}. ${keptLine(d)}`;
  const record: PendingRecord = { id, startedAt: pending.startedAt, backups: pending.backups, base: {}, listed: text };
  await updateRecords(root, env, (all, key) => void all.set(key, record));
  return finishListed(root, record, was, env);
}
// Issue #251: a transaction whose copies are gone, that the journal doesn't name, and that may have been committed for all its
// record says (stopped in the success clean-up, say, and the journal checked out since). Undoing it from the record would delete
// what it created and leave what it overwrote, so no file of it is changed: its paths and its record's entries are said, as a
// listing (finishListed), and it is over.
// Issue #314: so it is with a transaction that had done every step and can't be undone as a whole (mayBeCommitted): `went`, the
// files whose copy can't be used, with why. The copies that are left can be the only ones of an edit git doesn't hold, so they
// stay, each named, their folder marked kept as every kept one is (round 8, row 2), before the listing is saved: a run
// killed in between decides the same again.
// A file the apply created had no copy to lose, so it is said to be created; `went` empty: nothing it needs is a copy.
async function sayMaybeCommitted(root: string, env: NodeJS.ProcessEnv, was: JournalOnDisk, there: PendingRecord, { went, unusable }: CopiesGone): Promise<PlanError> {
  const files = Object.keys(there.backups).filter((p) => there.reads?.includes(p) !== true).sort();
  const created = files.filter((p) => there.backups[p] === null && there.base[p] === null);
  const others = files.length > created.length || went.size > 0;
  const left = await copiesThere(root, there);
  const some = await stagingExists(root, there.id);
  const which = ` (of ${[...went.keys()].sort().join(', ')})`;
  const copies =
    went.size === 0
      ? `the folder izzy-ds kept for it (${stagingDir(there.id)}) is gone`
      : !some
        ? `the copies izzy-ds made before it are gone${which}`
        : `some of the copies izzy-ds made before it are gone${[...went.values()].every((why) => why === COPY_GONE) ? '' : " or can't be used"}${which}`;
  const stay = left.map(([p, copy]) => {
    const why = unusable.get(p);
    return why === undefined ? `${copy} is ${p}'s version from before the apply` : `${copy} is there, but ${why === COPY_UNREADABLE ? "izzy-ds can't read it" : `isn't the copy izzy-ds made of ${p}`}`;
  });
  // the root is always named: a later run can say this again, to a shell in another folder
  const git = await gitAt(root, path.parse(path.resolve(root)).root);
  const facts =
    `the apply ${there.id} may have been applied in full, but ${JOURNAL_PATH} doesn't list it, and ${copies}, so izzy-ds changed ` +
    `none of its files: ${files.join(', ')}; izzy-ds no longer counts it as pending`;
  const undo =
    created.length === 0
      ? 'bring those files back as they were before it'
      : `delete the files it created (${created.join(', ')})${others ? ' and bring the others back as they were before it' : ''}`;
  const ways = `to keep it, plan the command again; to undo it, ${undo} (${git} status --ignored shows what is new or changed)`;
  const [found, way] = stay.length === 0 ? [facts, ways] : [withHint(facts, `the copies that are left stay: ${stay.join('; ')}`), withHint(ways, `delete ${stagingDir(there.id)} once you no longer need them`)];
  let text = withHint(found, way);
  for (const d of there.displaced ?? []) text = `${text}. ${keptLine(d)}`;
  if (left.length > 0 && !(await isKept(root, there.id)) && (await canKeep(root, there.id))) await markKept(root, there.id, text);
  // `staging`: whose copies these are, so a stop after this save leaves a listing that still finishes the sweep (finishListed)
  const record: PendingRecord = { id: there.id, startedAt: there.startedAt, backups: there.backups, base: {}, listed: text, ...(there.staging === undefined ? {} : { staging: there.staging }) };
  await updateRecords(root, env, (all, key) => void all.set(key, record));
  return finishListed(root, record, was, env, true);
}
// Issue #314. Invariant: a transaction that had done every step (`completed`, saved right before the journal lists it), and that
// the journal doesn't list, is undone as a whole or not at all. Only the clean-up after the commit deletes the copies of such an
// apply, so with one gone it was stopped in that, the plan in place as a whole, and a rollback from the copies left would undo a
// part of it. So its copies are all read before the first file is written, as the restore reads them, and one that can't be used
// (gone, no regular file, not readable, other bytes, or in a folder the apply didn't make) decides it: `went`. Only the copies
// the restore would use count (onlyRead): an apply that only created files needs none, so it is undone whole with its staging
// folder gone too, by the checkpoint in the per-user folder. With that gone as well nothing says which files it wrote: the
// restore would keep them and undo only what a command left (the record itself holds that), so none is changed. A remove is undone as far as its copies go (issue #234).
// Undefined: it never got that far; `loaded`: the copies read, for the restore to write from.
interface CopiesGone {
  went: ReadonlyMap<string, string>; // the paths the restore needs a copy of that can't be used, with why
  unusable: ReadonlyMap<string, string>; // those, and the read-only inputs' whose copy can't be used
}
async function copiesNeeded(root: string, record: PendingRecord, ev: Evidence): Promise<CopiesGone & { loaded: Loaded }> {
  const loaded = await loadCopies(root, record);
  const unusable = new Map<string, string>();
  for (const [p, c] of [...loaded.copies, ...(loaded.manifest === undefined ? [] : [[MANIFEST_PATH, loaded.manifest] as const])]) if ('missing' in c) unusable.set(p, c.missing);
  return { loaded, unusable, went: new Map([...unusable].filter(([p]) => !onlyRead(record, p, ev))) };
}
async function mayBeCommitted(root: string, there: PendingRecord, journal: Journal, env: NodeJS.ProcessEnv): Promise<CopiesGone | { loaded: Loaded } | undefined> {
  if (there.completed === undefined || there.removing !== undefined) return undefined;
  const record = await stepsResults(root, there); // as the restore is given it
  const ev = await evidenceOf(root, record, journal, env);
  const { loaded, ...gone } = await copiesNeeded(root, record, ev);
  if (gone.went.size > 0) return gone;
  const unknown = Object.keys(record.backups).some((p) => unverifiedStates(record, p, ev).length > 0);
  return unknown && (await stagingHeld(root, record)) === 'gone' ? gone : { loaded };
}
// The copies there are in `record`'s own staging folder, usable or not, each with the path it is of.
async function copiesThere(root: string, record: PendingRecord): Promise<[string, string][]> {
  if ((await stagingHeld(root, record)) !== 'held') return [];
  const realRoot = await resolveInside(root, '.');
  const there: [string, string][] = [];
  for (const [p, copy] of Object.entries({ ...record.backups, [MANIFEST_PATH]: manifestCopy(record.id) })) {
    if (copy !== null && (await lstat(path.join(realRoot, ...copy.split('/'))).catch(() => null)) !== null) there.push([p, copy]);
  }
  return there.sort(([a], [b]) => (a < b ? -1 : 1));
}
// The end of a listing (round 17, row 1), once its text is in the record: the journal's `pending` ended, then the record
// dropped. Nothing is swept: the folder is kept, or isn't this run's to remove. `sweep`: but an apply that may have been
// committed (sayMaybeCommitted) has its clean-up finished, its temp files and a staging folder with no copy left in it; its
// listing names its `staging`.
class Listed extends PlanError {} // a run that finished its own transaction, as a rollback that kept something does (rollbackRun)
async function finishListed(root: string, record: PendingRecord, was: JournalOnDisk, env: NodeJS.ProcessEnv, sweep = record.staging !== undefined): Promise<PlanError> {
  const edit = await endPending(root, record, was, () => null, true);
  if (sweep) await sweepState(root, (await copiesThere(root, record)).length > 0 ? record.id : null, [record], env);
  // Invariant: a listed record goes only with the note in the folder that stays: without it the next run takes that folder for
  // an apply whose record was lost. A person can have deleted the note since; one that is there stays as they left it
  if ((await stagingHeld(root, record)) === 'held' && !(await isKept(root, record.id)) && (await canKeep(root, record.id))) await markKept(root, record.id, record.listed ?? '');
  const error = new Listed('pending', withHint(record.listed ?? '', edit.changed ? keptLine(journalKept(record.id, edit)) : ''));
  await reportEnd({ error, restored: [] }); // issue #309: `listed` is in the record until it was said
  await dropPrivateCheckpoint(root, record.id, env); // T1-2: before the record that claims it
  await updateRecords(root, env, (all, realRoot) => {
    if (all.get(realRoot)?.id === record.id) all.delete(realRoot);
  });
  return error;
}
// Round 17, row 5: staging folders the journal doesn't name as pending (an owner.json's, its record lost, or one no record or
// owner.json claims) are listed, never taken over: each copy named with its path, and each folder marked kept where this run
// may write in it, so it no longer counts as pending; a folder another uid could have written gets no mark, and nothing in it
// is touched.
async function listUntied(root: string, ids: readonly string[], why: string): Promise<PlanError> {
  const said: string[] = [];
  for (const id of ids) {
    try {
      await assertStagingReal(root, id); // a link or a file is never read through: its own way out
    } catch (e) {
      said.push(messageOf(e));
      continue;
    }
    const head = `${stagingDir(id)} holds copies from an apply (${id}) ${why}, so izzy-ds can't tie them to the run that made them, and restored nothing: ${await copyList(root, id)}; `;
    if (await canKeep(root, id)) {
      const text = `${head}izzy-ds keeps this folder, never deletes it, and no longer counts it as pending`;
      await markKept(root, id, text);
      said.push(text);
    } else said.push(`${head}izzy-ds never takes this folder over or deletes it`);
  }
  return new PlanError('pending', said.join('. '));
}
// A staging folder --adopt lists is still there to list: a real folder, not kept, of no applied plan, and held by no record
// of this user's (row 6: another run may have listed it, or its owner rolled it back, meanwhile).
async function listable(root: string, journal: Journal, id: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  if (journal.pending !== null || journal.entries.some((e) => e.id === id)) return false;
  if (!(await stagingExists(root, id)) || (await isKept(root, id))) return false;
  return (await recordNow(root, env))?.id !== id;
}
// Every staging folder no record and no owner.json claims (not kept, not of an applied plan), for --adopt with nothing else
// pending: each is listed, never taken over (round 17, row 5).
async function unclaimedStagings(root: string): Promise<string[]> {
  const realRoot = await realpath(root).catch(() => null);
  if (realRoot === null || !(await realFolder(realRoot, '.izzy-ds')) || !(await realFolder(realRoot, STAGING_ROOT))) return [];
  const journal = await loadJournal(root).catch(() => null);
  const found: string[] = [];
  for (const name of (await readdir(path.join(realRoot, STAGING_ROOT)).catch(() => [] as string[])).sort()) {
    const id = `sha256:${name}`;
    if (!DIGEST_PATTERN.test(id) || journal?.entries.some((e) => e.id === id) === true || (await isKept(root, id))) continue;
    if ((await trustedOwner(root, id)) === null) found.push(id);
  }
  return found;
}

// A journal that doesn't parse names its way out (round 10, row 1): the journal as it was, then --rollback again. Round 18
// (finding 6): --adopt's re-read under the lock too, and git's merge-conflict markers (a committed journal, merged) are
// named as such, with the step that makes it parse: resolve the conflict.
const CONFLICT = /^(?:<{7}|>{7})(?: |$)|^={7}$/m;
async function journalOrWayOut(root: string): Promise<JournalOnDisk> {
  return readJournal(root).catch(async (e: unknown) => {
    if (!(e instanceof PlanError) || e.code !== 'invalid') throw e;
    const text = await readTextSafe(root, JOURNAL_PATH).catch(() => '');
    if (CONFLICT.test(text)) {
      throw new PlanError('invalid', `${JOURNAL_PATH} holds git merge-conflict markers, so izzy-ds can't read it and changed nothing: resolve the conflict in it, then run ${cli()} apply --rollback`);
    }
    throw new PlanError('invalid', `${e.message}; restore it, then run ${cli()} apply --rollback`);
  });
}

async function rollbackLocked(root: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  await assertStateFilesReal(root); // round 3, row 2 and round 4, row 1: never read state, or drop the record, through a link
  const disk = await journalOrWayOut(root);
  const { journal } = disk;
  // issue #234: a journal checked out meanwhile can name another transaction as pending (someone else's): this user's own is
  // finished from its record all the same, that journal is left as it is, and rollbackRun says what is still pending
  if (journal.pending === null || (await unnamed(root, await ownRecord(root, env), journal)) !== null) {
    // No journal `pending`. A per-user record of this repo's is either an applied plan's (the journal lists it), or a
    // transaction whose `pending` never reached the journal or was lost since (Codex A2-5: or one the journal lists as
    // applied without the record's `completed` matching that entry): it is rolled back from the record, which is trusted,
    // unlike repo content. Begin writes the record first, before owner.json, the steps and the copies (Codex A2-16), so
    // after a stop in begin the record can name copies that were never staged, or staged only in part: rollBack restores
    // only from a copy that holds the digest the record recorded for it (`base`), and keeps and lists a path whose copy
    // is absent or doesn't match, never writing over it. A record is dropped only once its staging folder is gone (round
    // 3, row 2). Then debris is swept (round 2, M-1).
    // A record marked with its kept list is a rollback stopped in its clean-up (round 11, row 3): rollBack finishes that
    // clean-up and the list is reported again, whether or not its staging folder was swept yet.
    const record = await ownRecord(root, env);
    if (record !== null && !isMarked(record) && legacyCompletion(record, journal) && (await stagingExists(root, record.id))) throw completionUnknown(record.id);
    // issue #234: a remove that reached its commit, with no entry of its id in the journal, is undone even with its copies gone:
    // nothing proves it was applied, and each path that isn't as before is listed (removalLeft: both its deletes are done).
    // Issue #251: so is an apply whose record has something to say that no rollback has said yet, but only one the record
    // proves was never committed; of any other the entries are said, and no file is changed
    // Issue #314: nor is one that had done every step, and lost some of its copies since
    let loaded: Loaded | undefined;
    if (record !== null && !isMarked(record) && !completedIn(record, journal)) {
      const maybe = await mayBeCommitted(root, record, journal, env);
      if (maybe !== undefined && 'went' in maybe) throw await sayMaybeCommitted(root, env, disk, record, maybe);
      if (maybe === undefined && record.displaced !== undefined && !neverCommitted(record) && !(await stagingExists(root, record.id))) {
        throw await sayMaybeCommitted(root, env, disk, record, await copiesNeeded(root, record, await evidenceOf(root, record, journal, env)));
      }
      loaded = maybe?.loaded;
    }
    if (record !== null && (isMarked(record) || (!completedIn(record, journal) && (loaded !== undefined || (await stagingExists(root, record.id)) || record.displaced !== undefined || (record.removing !== undefined && !(await removalLeft(root, record))))))) {
      const known = await stepsResults(root, record); // round 17, row 4
      return rollBackStopped(root, known, disk, env, (outcome) => keptAfterStop(root, known, outcome), loaded);
    }
    // issue #234: a remove past its commit whose journal something else changed since: finished, with both state files kept
    if (record !== null && completedIn(record, journal) && removalJournalMoved(record, disk.digest)) throw await finishRemoveKept(root, record, env);
    // Task 16: a remove past its commit can't be rolled back (its copies go in its clean-up); it is finished instead
    const unfinished = unfinishedRemove(journal);
    if (unfinished !== null) {
      await finishRemove(root, unfinished, env, record);
      return [];
    }
    await sweepState(root, null, record === null ? [] : [record], env);
    if (record !== null) await dropPrivateCheckpoint(root, record.id, env); // T1-2: before the record that claims it
    // always through the record lock, so a dead run's lock and its leftovers there are swept too (round 2, M-1)
    await updateRecords(root, env, (all, realRoot) => {
      if (record !== null) all.delete(realRoot);
    });
    return [];
  }
  const matched = await recordMatching(root, journal.pending, env);
  // round 17, row 8: a journal whose backups aren't the recorded ones: its copies listed and kept, and the pending ended
  if (matched === 'mismatch') throw await keepUntied(root, env, disk, "whose backups in the journal aren't the ones izzy-ds recorded when it began");
  // issue #314: the journal can have been put back from before the commit, and then it names the apply as pending again
  const maybe = isMarked(matched) || completedIn(matched, journal) ? undefined : await mayBeCommitted(root, matched, journal, env);
  if (maybe !== undefined && 'went' in maybe) throw await sayMaybeCommitted(root, env, disk, matched, maybe);
  const record = await stepsResults(root, matched); // round 17, row 4: a state staging's copy recorded first counts too
  return rollBackStopped(root, record, disk, env, (outcome) => keptAfterStop(root, record, outcome), maybe?.loaded);
}

// An apply while a rollback's clean-up is unfinished (its record marked, the journal's `pending` cleared): --rollback
// finishes it (round 11, row 3).
const rollbackUnfinished = (id: string) => new PlanError('pending', `the rollback of the apply ${id} stopped before it finished; run ${cli()} apply --rollback`);
// Round 13, row 3: an apply or a planning run while this user's per-user record holds a transaction the journal no longer
// lists as pending (its `pending` lost, or a begin stopped before it saved it): --rollback finishes it from the record, so no
// stale plan, nor a fresh one, starts over its copies.
const stoppedApply = (id: string) => new PlanError('pending', `the apply ${id} stopped before it finished; run ${cli()} apply --rollback`);

/**
 * Codex re-check 3, S1-3: whether a run may take over a dead checkout claim that carries the digest its begin was reserving
 * (the window between the begin's first per-user record write and its staging folder, where nothing else of it is in the
 * checkout). `finishing`: 'adopt' (--adopt, the way out once that run is gone for good) takes it over; 'rollback' takes it
 * over when this run's own per-user record holds that digest (its own --rollback finishes the transaction from the record);
 * anything else (an apply, a planning run's publication, a rollback without the record) is refused before the takeover,
 * so the claim keeps naming the transaction; one whose begin used this run's own per-user folder, which holds no record of
 * it, is free (that begin stopped before its record write). Exported for plan-file.ts's publication.
 */
export function reservedClaim(root: string, env: NodeJS.ProcessEnv, finishing: 'rollback' | 'adopt' | null = null): ClaimReserved {
  return (lock, owner) =>
    withCli(root, undefined, async () => {
      if (finishing === 'adopt') return;
      const mine = (await recordNow(root, env).catch(() => null))?.id === owner.reserving;
      if (mine && finishing === 'rollback') return;
      if (mine) throw stoppedApply(owner.reserving);
      // the begin wrote (or would have written) its record in this run's own per-user folder, which doesn't hold it: it
      // stopped before that write, or its rollback finished; nothing of the transaction is anywhere, so the claim is free
      const here = await realpath(userStateDir(env)).catch(() => null);
      if (here !== null && here === owner.reservingIn) return;
      throw new PlanError(
        'pending',
        `${lock} was left by an apply (pid ${owner.pid}${owner.host === hostname() ? '' : ` on ${owner.host}`}, started ${owner.startedAt}) stopped while it began transaction ${owner.reserving}, ` +
          `before it wrote anything in the checkout; as the run that began it (its user, with the per-user folder that holds its record), run ${cli()} apply --rollback; ` +
          `if that run, container or machine is gone for good, run ${cli()} apply --rollback --adopt`,
      );
    });
}

// ---- what a rollback leaves of the commands (issue #139) ------------------------------------------------------------
// A rollback restores the plan's own paths and deletes nothing a command wrote elsewhere: once it has finished, it says so,
// one line for each run step that ended or may have begun (run-leaves.ts). A running apply knows which those are. After a stop
// the notes read plan.json and nothing else of the transaction, so each of its run steps may have run.

// What each step in `reached` left, one line each. `plan`: null when plan.json isn't this apply's any more.
async function leftLines(root: string, record: PendingRecord, reached: readonly [number, RunReached][], plan: Plan | null, kept: readonly Kept[]): Promise<string[]> {
  const lines: string[] = [];
  for (const [index, how] of reached) {
    const step = plan?.steps[index];
    if (plan === null || step?.kind !== 'run') {
      lines.push(unknownRunLine(index, how, 'no plan'));
      continue;
    }
    const lockfile = lockfileOf(plan);
    const line = await runLeftLine(root, index, step.command, how, { packageManager: plan.packageManager, packageDir: plan.packageDir, ...(lockfile === undefined ? {} : { lockfile }) }, {
      restores: (rel) => Object.hasOwn(record.backups, rel),
      ...(lockfile === undefined ? {} : { lockfile: kept.some((k) => k.path === lockfile) ? 'kept' : 'restored' }),
      install: await installAgain(root, plan, step, ' again'),
    });
    if (line !== null) lines.push(line);
  }
  return lines;
}
// Says it, once the rollback's clean-up is done but for its record (issue #309): nothing that only serves a note runs before that, and a note that can't be
// worked out is the general line, never a failure of the rollback. `lead`: said once, first, when there is a line.
async function sayLeft(root: string, record: PendingRecord, reached: readonly [number, RunReached][], plan: () => Promise<Plan | null>, kept: readonly Kept[], lead?: string): Promise<void> {
  const sink = notes.getStore();
  const say = sink?.left ?? sink?.note;
  if (say === undefined || reached.length === 0) return;
  const work = async () => leftLines(root, record, reached, await plan(), kept);
  const lines = await work().catch(() => reached.map(([index, how]) => unknownRunLine(index, how)));
  for (const line of lines.length > 0 && lead !== undefined ? [lead, ...lines] : lines) say(line);
}
// The plan a stopped apply was applying: plan.json, when its digest is the record's id. Read bounded and never through a link:
// it only words a note, so one that can't be read that way gives the general line and changes nothing of the rollback.
const planOf = async (root: string, record: PendingRecord): Promise<Plan | null> => {
  const plan = await readPlanForNote(root);
  return plan?.digest === record.id ? plan : null;
};
const STOPPED_LEAD = withHint("the apply was stopped, and izzy-ds doesn't know how far it got", '');
// A rollback after a stop: the paths it put back, or the error `end` makes of its outcome. With a `report` both that and the
// notes on the commands are said while the record is there (issue #309); without one, once it is gone.
async function rollBackStopped(root: string, record: PendingRecord, disk: JournalOnDisk, env: NodeJS.ProcessEnv, end: (outcome: Restored) => Promise<Error | null>, loaded?: Loaded): Promise<string[]> {
  let error: Error | null = null;
  const tell = async (outcome: Restored) => {
    await sayLeft(root, record, (record.runs ?? []).map((i) => [i, 'maybe']), () => planOf(root, record), outcome.kept, STOPPED_LEAD);
    error = await end(outcome);
    await reportEnd({ error, restored: outcome.restored });
  };
  const first = notes.getStore()?.report !== undefined;
  const outcome = await rollBack(root, record, disk, env, true, undefined, false, first ? tell : undefined, loaded);
  if (!first) await tell(outcome);
  if (error !== null) throw error as Error;
  return outcome.restored;
}
// A rollback after a stop always finishes (round 10, row 1); what it kept is reported (round 8, row 2).
async function keptAfterStop(root: string, record: PendingRecord, outcome: Restored): Promise<Error | null> {
  if (outcome.kept.length === 0) return null;
  return new ApplyError(`the rollback finished, but ${keptList(record.id, await presentKept(root, record, outcome.kept))}`, { stepIndex: null, restored: outcome.restored, ran: [] });
}

// The manifest once the plan is applied: every kit create's digest and source, every recorded file's, kit deletes dropped, and every managed
// block the plan wrote at the digest of what it holds now (an emptied block is dropped).
function manifestAfter(manifest: KitManifest, plan: Plan, final: ReadonlyMap<string, Bytes | null>, version: string, impeccable?: ImpeccableRecord): KitManifest {
  const files = new Map(Object.entries(manifest.files));
  const blocks = new Map(Object.entries(manifest.blocks));
  for (const step of plan.steps) {
    if (step.kind === 'create' && step.owner === 'kit') files.set(step.path, { digest: sha256(step.contents), source: step.source ?? null });
    if (step.kind === 'record') files.set(step.path, { digest: step.digest, source: step.source });
    if (step.kind === 'delete' && final.get(step.path) === null) files.delete(step.path);
    if (step.kind === 'managed-block') {
      const now = final.get(step.path) ?? null;
      const found = now === null ? null : findBlock(text(now), step.path, step.marker);
      if (found) blocks.set(blockKey(step.path, step.marker), blockDigest(found.content));
      else blocks.delete(blockKey(step.path, step.marker));
    }
  }
  return { version: 1, kit: version, files: Object.fromEntries(files), blocks: Object.fromEntries(blocks), ...(impeccable ?? manifest.impeccable ? { impeccable: (impeccable ?? manifest.impeccable)! } : {}) };
}

// The journal entry: the plan's integration edits (set-platform-config included, as an edit of the config), the
// commands it ran, and every path absent at plan time that is present now (`created`, whatever step made it: a create,
// a managed block's new host, an integrate from '') or present at plan time and gone now (`deleted`).
// Codex re-check R4-7, re-check 3 S4-5: the plan's read-only inputs (readsOf: sync's config with the pin it fetched from)
// still hold what the plan was made from, or the apply fails (its rollback undoes the writes and leaves the edit). Asked before
// the manifest is saved, in the journal entry's own snapshot (journalEntry), and right before the journal is written, so the
// entry doesn't record success for a mirror of a pin the config no longer named at those checks (best effort against a
// change made during the run: design §9.6).
async function assertReadsHold(root: string, plan: Plan): Promise<void> {
  for (const p of readsOf(plan)) {
    if ((await readOrNull(root, p).then(digestOf, () => undefined)) !== plan.base[p]) {
      throw new Error(`${p} changed while izzy-ds was applying the plan, which was made from it; plan the command again`);
    }
  }
}
async function journalEntry(root: string, plan: Plan, expected: readonly (Expected | null)[], appliedAt: string): Promise<JournalEntry> {
  await assertReadsHold(root, plan);
  const edits: JournalEdit[] = [];
  for (const [i, step] of plan.steps.entries()) {
    if (step.kind === 'integrate') edits.push({ path: step.path, before: step.before, after: step.after, description: step.description, ...(step.reverse ? { reverse: step.reverse } : {}) });
    if (step.kind === 'set-platform-config') {
      const e = expected[i]!;
      edits.push({ path: CONFIG_PATH, before: text(e.before!), after: text(e.after!), description: `set platforms.${step.platform}: ${Object.keys(step.patch).join(', ')}` });
    }
  }
  const created: JournalEntry['created'] = [];
  const deleted: JournalEntry['deleted'] = [];
  const left: [string, string | null][] = [];
  for (const [p, was] of Object.entries(plan.base)) {
    const now = digestOf(await readOrNull(root, p));
    if (was === null && now !== null) created.push({ path: p, digest: now });
    if (was !== null && now === null) deleted.push({ path: p, digest: was });
    left.push([p, now]);
  }
  const runs = plan.steps.flatMap((s) => (s.kind === 'run' ? [s.command] : []));
  // fromEntries defines each key, so a path named __proto__ can't become a prototype
  return { id: plan.digest, command: plan.command, phase: plan.phase, appliedAt, kitVersion: plan.kitVersion, edits, runs, created, deleted, left: Object.fromEntries(left) };
}

// Issue #207: a `record` step writes nothing, so what a write checks is asked here, under the lock.
// The manifest still holds the entry the plan was made against (`saved`: or the one it records, of an apply stopped after it
// saved the manifest). The reason the step can't be recorded, or null.
interface Refusal {
  path: string;
  why: string;
}
function entryRefusal(plan: Plan, manifest: KitManifest, saved: boolean): Refusal | null {
  const step = recordSteps(plan).find((s) => !expectsEntry(manifest, s) && !(saved && holdsEntry(manifest, s)));
  return step === undefined ? null : { path: MANIFEST_PATH, why: `no longer holds the entry of ${step.path} that the plan was made against` };
}
// Every file step's path still leads to the place the plan was made for (issue #224: `moved`); a `record` step's is besides
// still the kit's own regular file, at its exact name (unrecordable).
async function targetRefusal(root: string, plan: Pick<Plan, 'steps'>): Promise<Refusal | null> {
  const seen = new Map();
  const realRoot = await resolveInside(root, '.');
  for (const step of plan.steps) {
    const why = step.kind === 'record' ? await unrecordable(root, step) : await moved(root, step, realRoot, seen);
    if (why !== null) return { path: stepPath(step)!, why };
  }
  return null;
}
// Both before the manifest is saved and before the journal names the plan applied: the place, and the very bytes whose digest
// the manifest gets, whatever a run step was allowed to change. The bytes are read in that place, and the path is asked again
// after it: a link moved during the read leads elsewhere then.
async function assertTargetsHold(root: string, plan: Plan): Promise<void> {
  const inPlace = async () => {
    const refusal = await targetRefusal(root, plan);
    if (refusal !== null) throw new Error(`${refusal.path} ${refusal.why}; ${PLAN_AGAIN}`);
  };
  await inPlace();
  for (const p of await changedRecords(root, plan)) throw new Error(`${p} changed while izzy-ds was applying the plan; ${PLAN_AGAIN}`);
  await inPlace();
}
// The `record` steps' files that no longer hold the bytes to record, each in its place (one that can't be read doesn't).
async function changedRecords(root: string, plan: Plan): Promise<string[]> {
  const out: string[] = [];
  for (const s of recordSteps(plan)) if ((await digestInPlace(root, s)) !== s.digest) out.push(s.path);
  return out;
}
// What a failed apply says of them: the rollback leaves each as it is, so the one who changed it is told, and that one of the
// commands that ran (`ran`) may have: planning again helps only once it leaves the file alone.
async function recordsLeft(root: string, plan: Plan, failure: string, ran: readonly (readonly string[])[]): Promise<string> {
  const changed = await changedRecords(root, plan);
  if (changed.length === 0) return failure;
  const unnamed = changed.filter((p) => !failure.includes(`${p} changed while`));
  const named = unnamed.length === 0 ? '' : `${unnamed.join(', ')} changed while izzy-ds was applying the plan`;
  const [it, files] = changed.length === 1 ? ['it', 'the file as it is'] : ['them', 'the files as they are'];
  const commands = ran.map((c) => `\`${c.join(' ')}\``).join(' or ');
  const again = ran.length === 0 ? '' : `if ${commands} changed ${it}, that command must leave ${files} before the plan can be made again`;
  return withHint(withHint(withHint(failure, named), 'izzy-ds kept the changed bytes'), again);
}

// Whether every path `entry`'s plan based still holds what that apply left (PR #21 review): a plan whose files were
// reverted since (a remove, a checkout, a delete by hand) is no longer applied, whatever the journal lists. A path izzy-ds
// can't read as a file (a folder, a link out of the repo) doesn't hold it.
async function holdsWhatItLeft(root: string, entry: JournalEntry): Promise<boolean> {
  for (const [p, left] of Object.entries(entry.left)) {
    if ((await readOrNull(root, p).then(digestOf, () => undefined)) !== left) return false;
  }
  return true;
}

/**
 * Applies `.izzy-ds/plan.json` (Task 3). Refuses, before writing anything: a plan this machine's user didn't make, one
 * other than `confirmedDigest`, one that needs consent the caller didn't give (re-derived from the disk), one made by
 * another izzy-ds version, one that lists conflicts (PlanError('conflicts')), a pending transaction this machine didn't start or of another plan, a step the ownership
 * table or the run allowlist refuses, and a stale file. Then runs the steps as one transaction (see the top of this
 * file); a failing step rolls back and throws ApplyError. A missing plan is 'nothing-to-apply' unless an apply is
 * pending, and a plan the journal already lists is 'already-applied'.
 */
export async function applyPlan(root: string, opts: ApplyOptions): Promise<ApplyResult> {
  const env = opts.env ?? process.env;
  return withCli(root, opts.pkgRoot, () => notes.run({ seen: new Set(), note: opts.note, left: opts.left, report: opts.report, reportMs: opts.reportMs }, async () => {
    await assertMayRun(root, env); // rounds 11 and 12: before the lock, which is a write too
    // one apply or rollback per repo at a time (review I-4): taken before anything is read, held to the end
    return withApplyLock(await realpath(root), env, () => applyLocked(root, opts, env), undefined, reservedClaim(root, env));
  }));
}

/**
 * Review 1, R13: a remove stopped after its commit (its journal's last entry, with this user's record, R01) is finished under
 * the checkout lock, before the CLI reads plan.json or asks for consent to anything, with or without a terminal: its
 * plan.json is still the committed remove's until its clean-up deletes it. A journal ending in a remove that no record
 * proves is refused (removeUnproven). Nothing else is done.
 */
export async function finishStoppedRemove(root: string, opts: { env?: NodeJS.ProcessEnv; note?: (s: string) => void; pkgRoot?: string } = {}): Promise<void> {
  const env = opts.env ?? process.env;
  if (unfinishedRemove(await loadJournal(root)) === null) return;
  await withCli(root, opts.pkgRoot, () => notes.run({ seen: new Set(), note: opts.note }, async () => {
    await assertMayRun(root, env);
    await withApplyLock(await realpath(root), env, async () => {
      await assertStateFilesReal(root);
      const unfinished = unfinishedRemove(await loadJournal(root)); // again, under the lock
      if (unfinished !== null) await finishRemove(root, unfinished, env, await ownRecord(root, env));
    }, undefined, reservedClaim(root, env));
  }));
}

async function applyLocked(root: string, opts: ApplyOptions, env: NodeJS.ProcessEnv): Promise<ApplyResult> {
  await assertStateFilesReal(root); // round 3, row 2 and round 4, row 1
  // round 11, row 3: a rollback stopped in its clean-up, past clearing the journal, is finished by --rollback before anything
  // else; no apply writes, or starts a transaction, over its record. Round 13, row 3: nor over any record of this repo's the
  // journal doesn't list (as pending, or as applied: a run killed in its clean-up), marked or not; the stale-plan refusal
  // never comes first, and its way out (a new plan, applied) would sweep the copies
  let stopped = await recordNow(root, env);
  // R01: a remove's record left after both its deletes is dropped (its stop came right before that, its last step)
  if (stopped !== null && (await removalLeft(root, stopped))) {
    await dropRemovalRecord(root, env, stopped.id);
    stopped = null;
  }
  // issue #234: the one reading of the journal that this apply decides on and writes over. A stopped transaction counts as
  // applied (its copies swept, below) only by the entry this very reading holds, never while its record is marked rolling back
  let disk = await readJournal(root);
  if (stopped !== null) {
    const { journal: now, digest } = disk;
    if (now.pending === null && isMarked(stopped)) throw unfinishedOwn(stopped);
    // a committed remove whose journal changed since, whatever entry that one ends with
    if (completedIn(stopped, now) && removalJournalMoved(stopped, digest)) throw await removeJournalChanged(root, stopped.id, true);
    if ((now.pending === null && !completedIn(stopped, now)) || (await unnamed(root, stopped, now)) !== null) throw unfinishedOwn(stopped);
  }
  // Task 16: a remove stopped in its clean-up is finished first (its plan.json goes with it, so it isn't applied again)
  const unfinished = unfinishedRemove(disk.journal);
  if (unfinished !== null) {
    await finishRemove(root, unfinished, env, stopped);
    disk = await readJournal(root); // it deleted the one read above
  }
  let plan: Plan;
  try {
    plan = await readPlan(root);
  } catch (e) {
    if (!(e instanceof PlanError && e.code === 'missing')) throw e;
    const pending = disk.journal.pending;
    if (pending === null) {
      // gate finding (kill sweep of a remove): a run stopped while it released the record lock (the remove's last calls,
      // after its record was dropped) left that lock or its renamed-away folder; this run writes no record, so it clears
      // only what a dead holder left, by the lock's own rules. The folder is there: the apply lock is held in it.
      await clearDeadUserStateLock(userStateDir(env), recordFile(env));
      return nothing();
    }
    await recordOf(root, pending, env); // a transaction this machine never started is reported as such
    throw new PlanError('missing', `plan.json is gone while an apply is pending; run ${cli()} apply --rollback`);
  }

  // 1. authorship, the confirmed digest, the kit version, the journal, consent
  await assertPlanMadeHere(root, plan, env);
  assertConfirmedPlan(plan, opts.confirmedDigest);
  const version = kitVersion(opts.pkgRoot);
  if (plan.kitVersion !== version) {
    throw new PlanError('invalid', `plan.json was made by izzy-ds ${plan.kitVersion}, but this is izzy-ds ${version}; re-run the command with izzy-ds ${version}`);
  }
  // A plan with conflicts is never partly applied: what it would leave out can change what the rest means, and the
  // checks at write time can see what the plan check couldn't (a foreign tokens-dist/registry.json under a home config).
  if (plan.conflicts.length > 0) throw new PlanError('conflicts', `the plan lists ${plan.conflicts.length} conflict(s); resolve them and plan again`);
  let journal = disk.journal;
  const entry = journal.entries.find((e) => e.id === plan.digest);
  if (entry !== undefined) {
    // a run killed in its clean-up (round 2, M-1); its copies only when this user's record still claims them (round 14, row 4)
    if (journal.pending === null) await cleanUpApplied(root, plan.digest, env, stopped?.id === plan.digest ? stopped : null);
    // applied only while its paths hold what that apply left (PR #21 review); a reverted one is never applied again under
    // the same id either, since the journal names each apply once: planning again gives it its own digest
    // issue #207: a recorded digest is what a `record` step left, so the manifest must still hold it
    const records = recordSteps(plan);
    const recorded = records.length === 0 || (await loadManifest(root).then((m) => records.every((s) => holdsEntry(m, s))));
    if (!recorded || !(await holdsWhatItLeft(root, entry))) {
      throw new PlanError('stale', `this plan was applied before (${plan.digest}), and its files no longer hold what that apply left; plan again`);
    }
    return { status: 'already-applied', applied: 0, ran: [], next: [] };
  }
  let record: PendingRecord | null = null;
  if (journal.pending !== null) {
    record = await recordOf(root, journal.pending, env);
    if (record.listed !== undefined) throw rollbackUnfinished(record.id); // round 17, row 1: --rollback ends it
    if (journal.pending.id !== plan.digest) {
      throw new PlanError('pending', `an apply of another plan is pending (${journal.pending.id}); run ${cli()} apply --rollback, then plan again`);
    }
    // round 3, row 4: a rollback under way is finished, never resumed as an apply (a record marked rolled back, round 11,
    // row 3, always has its journal marked rolling back first, or no `pending` at all)
    // issue #234: or its record is marked, and a journal changed since still names it unmarked
    if (journal.pending.rollingBack === true || isMarked(record)) {
      // after a stop: the team may have changed files since; it always finishes, keeping what it can't safely undo
      record = await stepsResults(root, record); // round 17, row 4
      const { id } = record;
      const own = record;
      await rollBackStopped(root, own, disk, env, async (outcome) => {
        const what = outcome.restored.length === 0 ? 'nothing needed restoring' : `restored ${outcome.restored.join(', ')}`;
        const kept = outcome.kept.length === 0 ? '' : `. ${keptList(id, await presentKept(root, own, outcome.kept))}`;
        return new ApplyError(
          `the last apply of this plan failed and its rollback was interrupted; izzy-ds finished the rollback (${what}). Nothing was applied: fix what made it fail, then apply again${kept}`,
          { stepIndex: null, restored: outcome.restored, ran: [] },
        );
      });
    }
  }
  // the retry is printed as the shell that runs the CLI reads it (Codex re-check R2-7, R3-4: --root from another folder)
  const shell = shellFolder.getStore();
  const consent = await applyConfirmation(
    root,
    plan,
    { isTTY: false, yes: opts.consented === true, ...(shell === undefined ? {} : { cwd: shell }), ...(opts.pkgRoot === undefined ? {} : { pkgRoot: opts.pkgRoot }) },
    env,
  );
  if (consent.kind !== 'none') throw new PlanError('invalid', consent.kind === 'refuse' ? consent.message : 'applying this plan needs confirmation');

  // 2. every command against the allowlist, and every step again as finalizePlan checked it (the same walk), before
  // anything is written. A resumed transaction's disk is part-applied, so there each step is walked right before its
  // write instead (writeStep, runStep), as every step is on a fresh apply too.
  const ctx = await context(root, plan, journal, opts);
  for (const step of plan.steps) if (step.kind === 'run') assertRunAllowed(step.command, ctx.compat, plan.packageManager, plan.packageDir, plan.command);
  // a command never resolves a package committed under node_modules (the tool-trust ruling, review I-2)
  // one listing per apply (round 2, I-2; round 4, the shared check/git.ts one): nothing in any node_modules folder in the
  // repository is committed
  const firstRun = plan.steps.find((st) => st.kind === 'run');
  if (firstRun?.kind === 'run') ctx.top = await assertNoCommittedNodeModules(root, firstRun.command);
  if (record === null) {
    const refusal = entryRefusal(plan, await loadManifest(root), false) ?? (await targetRefusal(root, { steps: recordSteps(plan) }));
    if (refusal !== null) throw stale(refusal.path, refusal.why);
    // a link that leads where izzy-ds may write nothing is refused as that, before it is called another place
    await assertPlanAllowed(root, plan.command, plan.steps, journal, ctx.links).catch(async (e: unknown) => {
      const cut = await cutOff(root, plan.steps, e);
      throw cut === null ? e : stale(cut.path, cut.why);
    });
    const elsewhere = await targetRefusal(root, plan);
    if (elsewhere !== null) throw stale(elsewhere.path, elsewhere.why);
  }
  await assertStagingReal(root, plan.digest);

  // 3. base: what the plan was made against, and what each step finds and leaves. A resume needs every staged copy, the
  // manifest's too, before it writes anything (round 11, row 1): otherwise a failure after it could no longer be undone
  const expected = expectations(plan, record === null ? await baseOnDisk(root, plan) : await resumeCopies(root, record));
  // review 1, R02: a fresh start of a plan bound to the journal and the manifest it was drafted from (remove) needs both as
  // they were: another apply committed since, or an owned file came back, and the plan no longer says what it removes
  if (record === null) for (const p of await draftedMoved(root, plan, disk.digest)) throw stale(p, 'changed after the plan was made');
  // Codex re-check R2-9: the checkpoint read once, for the resume check and for the steps the run skips alike
  let checkpoint: number[] | null = null;
  // T2-2: what the stopped run's checkpoint says it was writing and skipped, carried on by this run's checkpoints
  const prior = record === null ? null : await readCheckpoint(root, record.id, plan.steps.length, env);
  const skipped = [...(prior?.skipped ?? [])];
  if (record !== null) {
    // issue #234: refused before any step, on the reading every write below is made over
    if (plan.command === 'remove' && !(await coversJournal(root, record, journal))) {
      throw new PlanError(
        'stale',
        withHint(
          `${JOURNAL_PATH} changed while the remove was interrupted, ${SOMETHING_ELSE}, and the remove would delete what it holds now; izzy-ds overwrote nothing in it`,
          `run ${cli()} apply --rollback, which takes out only the remove's own pending mark, then plan again`,
        ),
      );
    }
    await resumeManifest(root, record);
    // issue #223: a manifest something else changed since is refused before any step or save, never taken in
    if (!(await manifestIsOwn(root, record, journal, env, digestOf(await manifestBytes(root))))) {
      throw new PlanError(
        'stale',
        `${MANIFEST_PATH} changed while the apply was interrupted, ${SOMETHING_ELSE}; izzy-ds overwrote nothing in it; run ${cli()} apply --rollback, which keeps it as it is, then plan again`,
      );
    }
    checkpoint = await doneSteps(root, plan, journal.pending!, env);
    await assertResumable(root, plan, expected, checkpoint, record);
    // issue #207: before a pending step runs, since its command could write through a link that leads elsewhere now
    const refusal = await targetRefusal(root, plan);
    if (refusal !== null) throw new PlanError('stale', `${refusal.path} ${refusal.why}; run ${cli()} apply --rollback, then plan again`);
  }

  // 4. the transaction
  const resuming = record !== null;
  if (record === null) {
    if (opts.review !== undefined) await opts.review(plan); // R2-6: under the claim, right before the fresh transaction
    disk = await startTransaction(root, plan, env, disk); // as it was saved, never read again: one checked out since isn't the apply's
    journal = disk.journal;
    record = await recordOf(root, journal.pending!, env);
  }
  if (resuming) await removeDebris(root, record, false); // the temp files a killed run left
  const done = new Set(checkpoint ?? (await doneSteps(root, plan, journal.pending!, env)));
  const previouslyDone = done.size;
  // issue #139: how far each command got, said more surely as this run learns it and never less: what the resume took as done
  // ran, and the step it resumed at may have; then what this run's own child did
  const resumedAt = resuming ? plan.steps.findIndex((_, i) => !done.has(i)) : -1;
  // issue #251: the step the stopped run was writing, by its checkpoint's write mark (none between two steps); with the checkpoint
  // lost, the one the resume starts at
  const mayBeWritten = prior === null ? resumedAt : prior.writing;
  const howFar = new Map(plan.steps.flatMap((_, i): [number, RunReached][] => (done.has(i) ? [[i, 'ran']] : i === resumedAt ? [[i, 'maybe']] : [])));
  const ran: string[][] = [];
  let index: number | null = null;
  const final = new Map<string, Bytes | null>();
  for (const e of expected) if (e) final.set(e.path, e.after);
  // Codex A2-4: every path a write of this process began on, and whether a command ran whose results went unrecorded
  // (then any path may hold its change, and the in-process rollback reverts as before)
  const wrote = new Set<string>();
  let unrecordedRun = false;
  let moved = false as boolean; // issue #234: a command ended with another journal in place than the apply's own (met once, so for good)
  try {
    // 5. each step not yet done, recorded done after it
    for (const [i, step] of plan.steps.entries()) {
      index = i;
      if (done.has(i)) continue;
      if (step.kind === 'run') {
        // Codex re-check R2-3, R3-1: every check first; a refusal there started nothing, so the in-process rollback keeps
        // its write guard (`wrote`) and a file the team saved before the refusal stays theirs (best effort against a change
        // made during the run: design §9.6)
        const launch = await prepareRun({ ...ctx, journal }, step, record);
        // what the command changed in the journaled files is recorded once it exits, whatever its exit code (round 9, row
        // 3): the apply's own, so a rollback after a later stop reverts it (recordRunResults: against the states right
        // before it started)
        const before = await resultStates(root, record, plan);
        await launch.recheck(); // S3-3: nothing awaited between it and the start
        ran.push(step.command);
        unrecordedRun = true;
        // review 1, L02: the paths the command changed join `wrote` once they are read, before they are recorded, so a
        // failed record write leaves the write guard on for every other path. A path unreadable before or after keeps
        // the guard off (any path may hold the command's change), as an unrecorded run did
        const known = async (current: PendingRecord) => {
          const changes = await runChanges(root, before, current, i);
          // issue #234: with the journal replaced meanwhile (read after the files), what changed may be a checkout's as well as
          // the command's: none of it is recorded as the apply's own, so a rollback keeps and lists it
          moved ||= await journalStill(root, disk)().then(() => false, () => true);
          if (moved) return { ...changes, now: [] };
          for (const [p] of changes.now) wrote.add(p);
          if (changes.complete) unrecordedRun = false;
          return changes;
        };
        try {
          await launch.start(); // re-run on resume: only idempotent installs are allowed
          howFar.set(i, 'ran'); // at its exit with 0, whatever fails after it
        } catch (e) {
          if (!(e instanceof NotStarted)) howFar.set(i, 'began');
          const failed = record;
          record = await known(failed)
            .then((changes) => recordRunResults(root, failed, env, changes, i))
            .then(
              (r) => ((unrecordedRun = false), r),
              () => failed,
            ); // the step's own failure is what is reported
          throw e;
        }
        record = await recordRunResults(root, record, env, await known(record), i);
        unrecordedRun = false;
        if (moved) throw new JournalChanged(); // issue #234: no later step runs in a checkout that isn't the one planned for
        // Codex IMP-1: an impeccable install's bundle, as the install left it, recorded before the step's checkpoint
        const previous = record.impeccable ?? (await loadManifest(root)).impeccable;
        const seen = await impeccableRecordAfter(root, [step], previous);
        if (seen !== previous && seen !== undefined) record = await recordImpeccable(root, record, env, seen);
        ctx.links = await readAgentLinks(root, { packageDir: plan.packageDir }); // a command may have made a link
      } else {
        const e = expected[i]!;
        const now = digestOf(await readOrNull(root, placeIn(step, e.path)));
        if (now !== digestOf(e.after)) {
          // a file step whose target already holds its result is done (a run killed before its journal save)
          if (now !== digestOf(e.before)) throw new Error(`${e.path} changed while izzy-ds was applying the plan`);
          wrote.add(e.path);
          // Codex re-check 4, T2-2: the checkpoint names the step before its write, so a stop part way, or right after it,
          // leaves evidence that the apply wrote it (evidenceOf), and a team save of a later step's bytes never does
          await writeProgress(root, record.id, { done: i, writing: i, skipped }, env);
          // what the checkpoint calls done was written, but for a step it calls skipped; `mayBeWritten` may have been
          const written = () => expected.flatMap((x, n) => (x && x.after !== null && ((done.has(n) && !skipped.includes(n)) || n === mayBeWritten) ? [x.path] : []));
          record = await writeStep({ ...ctx, journal }, step, e.after, record, env, written);
        } else if (prior?.writing !== i) {
          // T2-2: its bytes were there before this apply wrote them (the stopped run named no write of it): done, and never
          // the apply's own, so a rollback leaves them
          skipped.push(i);
        }
      }
      done.add(i);
      // Codex A2-14: every step before it is done too (they run in order)
      await writeProgress(root, record.id, { done: i + 1, writing: null, skipped }, env);
    }
    // 7. the manifest, then the journal entry with pending cleared
    index = null;
    // Codex re-check R4-7: the read-only inputs the plan was made from (A4-8) are still as planned when it is committed: an
    // edit made while it applied (a pin changed while the repair wrote the old pin's mirror) fails it, and the rollback
    // undoes the writes and leaves the edit (restore skips a read-only input)
    await assertReadsHold(root, plan);
    // what an impeccable install step left on disk is read now, after every step ran, so the record exists only when the run succeeded
    // issue #223: read once, and only a manifest this transaction left is built on
    const held = await manifestBytes(root);
    if (!(await manifestIsOwn(root, record, journal, env, digestOf(held)))) throw new Error(MANIFEST_CHANGED);
    const before = parseManifest(held === null ? null : text(held));
    // issue #207: again right before the manifest is saved, on a resumed apply too, whose record step is done already
    const refusal = entryRefusal(plan, before, true);
    if (refusal !== null) throw new Error(`${refusal.path} ${refusal.why}`);
    await assertTargetsHold(root, plan);
    // Codex IMP-1: what each install step left, as recorded when it succeeded; a record begun by a build before that
    // (no observation, an install step in the plan) reads the disk now, as it did
    const installs = plan.steps.some((st) => st.kind === 'run' && impeccableInstall(st.command));
    const impeccable = !installs ? before.impeccable : (record.impeccable ?? (await impeccableRecordAfter(root, plan.steps, before.impeccable)));
    const manifest = manifestAfter(before, plan, final, version, impeccable);
    // the manifest a run step changed is saved with that change kept: recorded first, so a stop right after the save
    // reverts it rather than taking it for the team's (round 8, row 2). Begin recorded the one with no run step's change
    // Codex IMP-7: a manifest the plan leaves as it was (the same contents, compared canonically) keeps its bytes: a compact
    // or older-formatted one is never rewritten by a plan that changes nothing in it
    const unchanged = held !== null && canonicalJson(manifest) === canonicalJson(before);
    const saved = unchanged ? digestOf(held) : sha256(manifestText(manifest)); // what the manifest holds from here on
    if (!unchanged) {
      // T2-2: the commit is the step after the last; its planned manifest is the apply's own once the checkpoint names it
      await writeProgress(root, record.id, { done: plan.steps.length, writing: plan.steps.length, skipped }, env);
      record = await recordResults(root, record, env, [[MANIFEST_PATH, saved]], plan.steps.length);
      wrote.add(MANIFEST_PATH);
      await saveManifest(root, manifest, tempNameFor(record.id, 'file', MANIFEST_PATH), manifestStill(root, digestOf(held), MANIFEST_CHANGED));
      await ownLikeFolder(root, MANIFEST_PATH);
    }
    const entry = await journalEntry(root, plan, expected, (opts.today ?? todayUTC)());
    // saved first, assigned after (round 4, row 5): if the save fails, the rollback works on the journal as it is on disk
    const next: Journal = { ...journal, entries: [...journal.entries, entry], pending: null };
    // R01: a remove's record binds the two state files its commit leaves, so its clean-up deletes only those
    const removing = plan.command === 'remove' ? { manifest: saved, journal: sha256(journalText(next)) } : undefined;
    record = await markCompleted(root, record, env, entry, removing); // Codex A2-5: the per-user evidence first, then the journal
    await assertReadsHold(root, plan); // S4-5: and again at the commit boundary, right before the journal names it applied
    await assertTargetsHold(root, plan); // issue #207: a refusal here takes the saved manifest back
    disk = await writeJournal(root, next, record.id, disk, manifestStill(root, saved, MANIFEST_CHANGED)); // issue #223
    journal = next;
  } catch (err) {
    const failed = index === null ? 'recording the applied plan' : `step ${index + 1}`;
    const why = await recordsLeft(root, plan, messageOf(err), ran);
    // the record as it is on disk (round 7, row 5): a step that failed part way may have saved folders it made
    // issue #23 (U3-2): reconciled with staging's trusted copy of the steps, as every other recovery reads it (recordOf,
    // the rollback after a stop): a stop between an earlier run's two result writes left its state in that copy alone
    const current = await ownRecord(root, env).catch(() => null);
    if (current !== null && current.id === record.id) record = await stepsResults(root, current).catch(() => current);
    const own = record;
    let outcome: Restored;
    let end: ApplyError | undefined;
    // with a `report` said while the record is there, as after a stop (rollBackStopped); a run killed before that leaves a record
    // whose `runs` give the next --rollback the lines on the commands. Why the step failed is in no record
    const tell = async (o: Restored) => {
      end = await rolledBack(o);
      await reportEnd({ error: end, restored: o.restored });
    };
    const rolledBack = async (o: Restored): Promise<ApplyError> => {
      // issue #139: what the rollback doesn't undo, said only here: its clean-up is done
      const commands = plan.steps.flatMap((st, i): [number, RunReached][] => {
        const how = howFar.get(i);
        if (st.kind !== 'run' || how === undefined || (plan.command === 'remove' && formOf(st.command) === 'install')) return []; // a remove's install: `reinstall` below
        return [[i, how]];
      });
      await sayLeft(root, own, commands, () => Promise.resolve(plan), o.kept);
      const what = o.restored.length === 0 ? 'nothing needed restoring' : `restored ${o.restored.join(', ')}`;
      // review 1, R03: a remove whose install had started leaves node_modules (and maybe the lockfile) as the install left
      // them; the outcome names the package manager's install, which brings them back in line with the restored files
      // Z13: only when the install was started, by this run or by a stopped one before it (issue #139: `howFar`), or may have
      // been; printed with the folder it runs in
      const at = plan.command === 'remove' ? plan.steps.findIndex((st) => st.kind === 'run') : -1;
      const started = howFar.get(at);
      const reinstall = started !== undefined ? `the install ${started === 'maybe' ? 'may have' : 'had'} started, so ${await installAgain(root, plan, plan.steps[at] as Extract<ApplyStep, { kind: 'run' }>, '')} to bring node_modules and the lockfile back in line` : '';
      return new ApplyError(withHint(`${failed} failed: ${why}; the plan was rolled back (${what})`, reinstall), { stepIndex: index, restored: o.restored, ran });
    };
    const first = notes.getStore()?.report !== undefined;
    try {
      outcome = await rollBack(root, own, disk, env, false, unrecordedRun ? undefined : wrote, moved || err instanceof JournalChanged, first ? tell : undefined); // in-process: it saw every write; the staged manifest too (review M-1)
    } catch (again) {
      if (again instanceof NotSaid) throw new NotSaid(`${failed} failed: ${why}; ${again.message}`, { stepIndex: index, restored: again.restored, ran });
      if (again instanceof ApplyError && again.message.startsWith('rolling back finished')) {
        throw new ApplyError(`${failed} failed: ${why}; ${again.message}`, { stepIndex: index, restored: again.restored, ran });
      }
      // round 12, row 2: no refusal inside a rollback names `izzy-ds apply --rollback` any more (round 11, row 6's guard
      // against naming it twice went with the copy refusals), so it is named once, here
      throw new ApplyError(`${failed} failed: ${why}; rolling back failed too: ${messageOf(again)}; run ${cli()} apply --rollback`, { stepIndex: index, restored: [], ran });
    }
    if (outcome.left.length > 0) throw new ApplyError(`${failed} failed: ${why}; the rollback is not finished: ${leftMessage(outcome)}`, { stepIndex: index, restored: outcome.restored, ran });
    throw end ?? (await rolledBack(outcome));
  }

  if (plan.command === 'remove') await finishRemove(root, journal.entries.at(-1)!, env, record, false); // Task 16: the manifest and the journal last
  else await cleanUpApplied(root, plan.digest, env, record);
  return { status: 'applied', applied: plan.steps.length - previouslyDone, ran, next: plan.next };
}
