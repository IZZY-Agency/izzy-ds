// The apply engine (spec §9.3, §9.5): the one place a plan changes a user's repo. A plan is applied only when this
// machine's user made it, it is the plan the developer confirmed, the consent it needs is re-derived from the disk,
// it was made by this izzy-ds version, and every file it touches still holds what it held at plan time. The steps run
// as one staged, journaled transaction: every touched file is copied to `.izzy-ds/staging/<hex>/` first, each step is
// recorded done in the journal's `pending`, a failure restores the copies, and a run killed half-way is resumed (or
// rolled back) by the next `izzy-ds apply` (or `--rollback`).
//
// After a stop, `izzy-ds apply --rollback` always finishes in one run (round 10, row 1): what it can't safely undo is kept,
// listed with its reason and its copy from before the apply, and never touched. Round 11: a resume needs every staged
// copy (resumeCopies); a rollback records its kept list per user before it clears the journal, and a stop anywhere in its
// clean-up is finished by the next --rollback (finishCleanUp); and before any write, everything a run will write to or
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
// resolves at that moment (assertPlanAllowed on that step), so a symlinked folder swapped in after the plan check
// can't carry a write into `.git`, `node_modules` or another class. This file is on test/repo/hygiene.test.ts's
// WRITE_ALLOWLIST only for the recursive delete of `.izzy-ds/staging/<hex>` (removeStagingDir), after resolveInside,
// and only once no folder on that path is a symlink.
import { AsyncLocalStorage } from 'node:async_hooks';
import { Buffer } from 'node:buffer';
import type { Stats } from 'node:fs';
import { chmod, lchown, lstat, readFile, readdir, realpath, rm, rmdir, stat } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { adapters } from '../../adapters/index.js';
import { loadCompat, type Compat } from '../../core/compat.js';
import { CONFIG_PATH, ConfigError, parseConfig } from '../../core/config.js';
import { isRepoPath, mkdirSafe, readBytesSafe, readTextSafe, removeFileSafe, resolveInside, sha256, toRepoPath, writeFileSafe } from '../../core/safe-fs.js';
import { findPoisonedKey, prettyJson } from '../json.js';
import { kitVersion } from '../package.js';
import {
  assertRootMayStart,
  checkUserStateFile,
  ensureUserStateDir,
  foreignOwned,
  mayUse,
  ownershipRefusal,
  pendingRecordPath,
  shellWord,
  userNameOf,
  userStateDir,
  assertNotApplying,
  withApplyLock,
  withUserStateLock,
  writeUserStateFile,
  type Owned,
} from '../user-dir.js';
import { blockDigest, findBlock, upsertBlock } from './blocks.js';
import { applyConfirmation, assertConfirmedPlan, assertPlanMadeHere, plansMadeHere } from './consent.js';
import { loadJournal, saveJournal, type Journal, type JournalEdit, type JournalEntry, type PendingTransaction } from './journal.js';
import { MANIFEST_PATH, blockKey, loadManifest, manifestText, parseManifest, saveManifest, type KitManifest } from './manifest.js';
import { assertPlanAllowed, kitPathTrusted, readAgentLinks, type AgentLinks } from './ownership.js';
import { DIGEST_PATTERN, JOURNAL_PATH, STAGING_ROOT, backupPath, fold, isProjectEditPath, isStatePath, stagingDir, tempNameFor } from './paths.js';
import { readPlan } from './plan-file.js';
import { PlatformPatchError, mergePlatformPatch } from './platform-patch.js';
import { assertNoCommittedNodeModules, assertRunAllowed, createRunner, runPathArgs, type CommandRunner } from './run.js';
import { PLAN_DIFF_PATH, PLAN_PATH, PlanError, type ApplyStep, type Conflict, type Plan } from './types.js';

export const STAGING_DIR = STAGING_ROOT; // '.izzy-ds/staging'

export interface ApplyOptions {
  runner?: CommandRunner;
  today?: () => string; // UTC YYYY-MM-DD for JournalEntry.appliedAt; default: the UTC date now
  pkgRoot?: string; // for the kitVersion check and the default runner
  confirmedDigest: string; // the digest of the plan the CLI showed and the developer confirmed (round 9, M-6)
  consented: boolean; // the developer typed the answer, or passed --yes
  env?: NodeJS.ProcessEnv; // for the per-user records; tests set XDG_CONFIG_HOME
  note?: (s: string) => void; // round 14, row 4: what the run says besides its result (a staging folder no record claims)
}
export interface ApplyResult {
  status: 'applied' | 'already-applied' | 'nothing-to-apply';
  applied: number;
  conflicts: Conflict[];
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
interface Expected {
  path: string;
  before: Bytes | null;
  after: Bytes | null;
}
interface Context {
  root: string;
  plan: Plan;
  journal: Journal;
  links: AgentLinks; // read again after each run step, which may have made a link (Task 3 review M-4)
  compat: Compat;
  runner: CommandRunner;
}

const codeOf = (e: unknown) => (e as NodeJS.ErrnoException | null)?.code ?? '';
const isMissing = (e: unknown) => ['ENOENT', 'ENOTDIR'].includes(codeOf(e));
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const text = (b: Bytes) => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('utf8');
const bytes = (s: string): Bytes => Buffer.from(s, 'utf8');
const digestOf = (b: Bytes | null) => (b === null ? null : sha256(b));
const stepPath = (s: ApplyStep): string | null => (s.kind === 'run' ? null : s.kind === 'set-platform-config' ? CONFIG_PATH : s.path);
const nothing = (): ApplyResult => ({ status: 'nothing-to-apply', applied: 0, conflicts: [], ran: [], next: [] });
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
  kit: z.array(z.string()).optional(), // the plan's kit-owned creates: restored only while kitPathTrusted holds
  journal: digestSchema.nullable().optional(), // the journal's digest when it began; null: there was none (round 2, M-1)
  // Round 11, row 3: set once a rollback has done its restores, before it clears the journal: every path or folder it kept,
  // with its reason and its copy. Its clean-up is under way until the record is dropped, its last step; a stop before that
  // is finished by the next --rollback, which reports this list again, and no apply starts a transaction over it.
  kept: z.array(z.strictObject({ path: z.string(), why: z.string().nullable(), copy: z.string().nullable(), note: z.string().optional() })).optional(),
  // Round 12, row 3: set by a rollback with no journal `pending` (lost, or never saved), before its first restore.
  rollingBack: z.literal(true).optional(),
  // Round 16: taken over by `izzy-ds apply --rollback --adopt` (adoptPending), from staging's copy of the steps: no folder
  // identities came with it (another machine's, or lost with the record), so its rollback writes nothing through a link
  // anywhere on a path, and removes a folder the apply created only while it is an empty folder
  adopted: z.literal(true).optional(),
  // Round 15, row 5: each backed-up path's permission bits when it began, the manifest's too: every copy and every restore
  // gets them, whatever the umask
  modes: z.record(z.string(), z.number().int().min(0).max(0o777)).optional(),
});
type PendingRecord = z.infer<typeof transactionSchema>;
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
  const parsed = findPoisonedKey(json) === null ? recordsSchema.safeParse(json) : null;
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
  const ways = `${ELSEWHERE}; ${ADOPT_WAY}`;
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
async function recordOf(root: string, pending: PendingTransaction, env: NodeJS.ProcessEnv): Promise<PendingRecord> {
  const dir = await ensureUserStateDir(env);
  const record = (await readRecords(dir, env)).get(await realpath(root));
  if (record === undefined || record.id !== pending.id) throw recordLost(pending);
  if (prettyJson(record.backups) !== prettyJson(pending.backups)) {
    throw new PlanError('tampered', `${JOURNAL_PATH}: the pending transaction's backups aren't the ones izzy-ds recorded when it began; restore them by hand`);
  }
  return record;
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
// Why a recorded folder that is now another one gets nothing (the restore's reason, round 4 row 3).
const notTheOne = (record: PendingRecord, rel: string) => `its folder ${rel} isn't the one ${madeByPlan(record, rel) ? 'the apply created' : 'that was there when the apply began'}`;
const notPlaced = (rel: string) => `its folder ${rel} isn't one izzy-ds placed there`;
const UNRECORDED = "wasn't there when the apply began, and izzy-ds has no record of making it";

export { tempNameFor }; // paths.ts's, for the tests that plant a killed run's debris

// Saves, in the per-user record (written in full and synced, then renamed into place: writeUserStateFile), the identity of
// each folder in `made`: one just made under its temp name (placed false, from mkdirSafe's placing), or every level now
// renamed into place (placed true).
async function recordFolders(root: string, record: PendingRecord, env: NodeJS.ProcessEnv, made: Record<string, SegmentId>): Promise<PendingRecord> {
  const next: PendingRecord = { ...record, segments: { ...(record.segments ?? {}), ...made } };
  await updateRecords(root, env, (all, realRoot) => {
    if (all.get(realRoot)?.id === record.id) all.set(realRoot, next);
  });
  return next;
}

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
async function checkFolders(root: string, record: PendingRecord, env: NodeJS.ProcessEnv, p: string, make: boolean): Promise<PendingRecord> {
  const realRoot = await resolveInside(root, '.');
  const segments = p.split('/').slice(0, -1);
  const nothing = make ? 'izzy-ds writes nothing into it' : 'izzy-ds deletes nothing in it';
  const markPlaced = async (rel: string) => {
    record = await recordFolders(root, record, env, { [rel]: { ...(record.segments ?? {})[rel]!, placed: true } });
  };
  for (let i = 1; i <= segments.length; i++) {
    const rel = segments.slice(0, i).join('/');
    const abs = path.join(realRoot, ...segments.slice(0, i));
    const st = await lstat(abs, { bigint: true }).catch((e: unknown) => {
      if (isMissing(e)) return null;
      throw e;
    });
    if (st === null) {
      if (!madeByPlan(record, rel)) throw new Error(`its folder ${rel} is gone; ${nothing}`);
      if (!make) return record; // nothing below it to delete
      await mkdirSafe(root, rel, {
        temp: tempNameFor(record.id, 'dir', rel),
        placing: async (made) => {
          record = await recordFolders(root, record, env, { [rel]: { dev: String(made.dev), ino: String(made.ino), link: false, birth: String(made.birth), placed: false } });
        },
      });
      await markPlaced(rel);
      await ownLikeFolder(root, rel);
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
async function foldersLeft(root: string, record: PendingRecord): Promise<{ path: string; why: string }[]> {
  const realRoot = await resolveInside(root, '.');
  const out: { path: string; why: string }[] = [];
  for (const rel of record.folders ?? []) {
    const abs = path.join(realRoot, ...rel.split('/'));
    const st = await lstat(abs, { bigint: true }).catch(() => null);
    if (st === null) continue;
    const match = recordedMatch(record, rel, idOf(st));
    if (match === 'same' || match === 'proven') continue;
    if (match === 'other') out.push({ path: rel, why: "it isn't the folder the apply created" });
    // 'unproven' still there after the debris sweep holds something (an empty one is removed): izzy-ds can't tell it is its own
    else if (match === 'unplaced' || match === 'unproven') out.push({ path: rel, why: 'izzy-ds never placed it there' });
    else if (st.isSymbolicLink()) out.push({ path: rel, why: `it ${UNRECORDED}; it is a link` });
    else if (!st.isDirectory() || (await readdir(abs)).length > 0) out.push({ path: rel, why: `it ${UNRECORDED}; it holds files izzy-ds never wrote` });
    else out.push({ path: rel, why: `it ${UNRECORDED}` });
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
  | { kind: 'other'; reachable: boolean; why: string };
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
    if (now === 'denied') return { kind: 'other', reachable: true, why: '' };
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

// The refusal for a run whose transaction this isn't (ownerOf), and its way out. It never names a chown, and never a folder
// mayUse refuses for the uid that would run it (round 16, row 3):
// - `other`, reachable: the one way out that reaches its record however sudo treats HOME, the command as its owner (round
//   14, row 3: `sudo` for root, `sudo -u <name>`, the name this machine has for the uid (round 15, row 6), or on Linux, for a
//   uid with no name here, `sudo setpriv --reuid=<uid> --regid=<gid> --clear-groups`; nothing for this run's own uid, unless
//   it runs under sudo from another uid) and XDG_CONFIG_HOME set to the folder above its recorded per-user folder;
// - `lost`, or `other` unreachable: finish it where it began, or, round 16, if that run, container or machine is gone for
//   good, `izzy-ds apply --rollback --adopt` (adoptPending), which takes it over and rolls it back by --rollback's rules;
// - `unreadable` (row 6): the folder that can't be entered, its chmod, then --rollback; or --adopt.
// Round 16 removed round 15's steps by hand: followed in a shell they overwrote team edits and went through the team's links.
const ELSEWHERE = 'if izzy-ds ran in a container or on another machine, finish it there';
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
const ADOPT_WAY = 'if that run, container or machine is gone for good, run izzy-ds apply --rollback --adopt';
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
async function refusalOf(subject: Subject, id: string, owner: Owner, decision: Exclude<Decision, { kind: 'me' }>, me: Me, env: NodeJS.ProcessEnv): Promise<PlanError> {
  const self = await selfPrefix(me, env);
  if (decision.kind === 'unreadable') {
    return new PlanError(
      'pending',
      `${headOf(subject, id, owner, `, which uid ${me.uid} can't read (${decision.folder} can't be entered)`)}make it readable again (chmod u+rwx ` +
        `${shellWord(decision.folder)}), then run ${self}izzy-ds apply --rollback; or, if that folder is gone for good, run izzy-ds apply --rollback --adopt`,
    );
  }
  const head = headOf(subject, id, owner, decision.why);
  if (decision.kind === 'lost' || !decision.reachable) return new PlanError('pending', `${head}${ELSEWHERE}; ${ADOPT_WAY}`);
  const dir = owner.stateDir;
  const as = await asOwner(owner, me, env);
  const xdg = dir === undefined ? '' : `env XDG_CONFIG_HOME=${shellWord(path.dirname(dir))} `;
  const run =
    as === null
      ? `run izzy-ds apply --rollback as uid ${owner.uid}${dir === undefined ? '' : `, with XDG_CONFIG_HOME=${shellWord(path.dirname(dir))}`}`
      : `run ${as}${xdg}izzy-ds apply --rollback`;
  return new PlanError('pending', `${head}${run}; ${ELSEWHERE}`);
}
// Round 14, row 7: another uid's state this run can't read (a umask of 077 when it was written, before row 7's modes).
async function notReadable(what: string, owner: Owner, me: Me, env: NodeJS.ProcessEnv): Promise<PlanError> {
  const who = owner.uid === 0 ? 'root' : `uid ${owner.uid}`;
  const as = await asOwner(owner, me, env);
  const run = as === null ? `run izzy-ds apply --rollback as uid ${owner.uid}` : `run ${as}izzy-ds apply --rollback`;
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
    return { record: (await readRecords(dir, env)).get(await realpath(root)) ?? null };
  } catch (e) {
    return { record: null, ...(e instanceof PlanError ? { error: e } : {}) };
  }
}

// What is pending in this repo, decided before anything is written, read only. Round 16, row 3: this run's own record is
// asked first, for the journal's `pending` as for a staging folder; it alone makes a transaction this run's.
// - `other`: a transaction this run's record doesn't hold, from the journal's `pending`, or, with no `pending` (lost, or set
//   to null), from a staging folder's owner.json (row 1: never `mine`, whatever uid it names), with the refusal ownerOf's
//   answer builds (`decision`, which adoptPending reads; `id`: its digest);
// - `mine`: this run's own, held by the journal (`journal`) or by its per-user record alone (`record`, round 13, row 3;
//   `marked`: a rollback under way);
// - null: none. A staging folder that is kept, or of a plan the journal lists as applied, holds nothing pending; one with no
//   owner.json never blocks (the sweep names it, with --adopt).
type Pending =
  | { other: PlanError; decision?: Exclude<Decision, { kind: 'me' }>; id?: string; owner?: Owner }
  | { mine: string; held: 'journal' }
  | { mine: string; held: 'record'; marked: boolean };
async function pendingHere(root: string, env: NodeJS.ProcessEnv): Promise<Pending | null> {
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
      const decision = await ownerOf(root, owner, me, pending.id, record?.id === pending.id, env, own.error);
      if (decision.kind !== 'me') return { other: await refusalOf({ journal: true }, pending.id, owner, decision, me, env), decision, id: pending.id, owner };
    }
    return { mine: pending.id, held: 'journal' };
  }
  const applied = (id: string) => journal?.entries.some((e) => e.id === id) === true;
  // round 14, row 5: this run's own record outranks any owner.json: the transaction it holds is this run's
  if (record !== null && !applied(record.id)) return { mine: record.id, held: 'record', marked: record.kept !== undefined || record.rollingBack === true };
  if (me === null) return null;
  const realRoot = await realpath(root).catch(() => null);
  if (realRoot === null || !(await realFolder(realRoot, '.izzy-ds')) || !(await realFolder(realRoot, STAGING_ROOT))) return null;
  for (const name of (await readdir(path.join(realRoot, STAGING_ROOT)).catch(() => [] as string[])).sort()) {
    const id = `sha256:${name}`;
    if (!DIGEST_PATTERN.test(id) || applied(id) || (await isKept(root, id))) continue;
    const owner = await readOwner(root, id);
    if (owner === null) continue; // round 14, row 4: no owner.json claims it, so it never blocks (the sweep names it)
    if ('unreadable' in owner) return { other: await notReadable(stagingDir(id), owner.unreadable, me, env) };
    // row 1: this run's record doesn't hold it (it would have been `mine` above), so it is never this run's
    const decision = await ownerOf(root, owner, me, id, false, env, own.error);
    if (decision.kind !== 'me') return { other: await refusalOf({ staging: id }, id, owner, decision, me, env), decision, id, owner };
  }
  return null;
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
  if (found !== null && 'other' in found) throw found.other;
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
  await assertMayRun(root, env);
}

/**
 * Round 13, rows 1 and 3: a planning run refuses, before it writes, while anything is pending in this repo: another run's
 * transaction with its way out (row 1(b)), or one whose record is lost (round 16, row 1: --adopt); this user's own, in the
 * journal or in its per-user record alone (marked or not), naming only `run izzy-ds apply --rollback`, which finishes it, so
 * no stale plan is followed by a fresh one over its copies.
 */
export async function assertMayPlan(root: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const found = await pendingHere(root, env);
  if (found !== null) {
    if ('other' in found) throw found.other;
    if (found.held === 'journal') throw new PlanError('pending', `an interrupted apply (${found.mine}) is pending; run izzy-ds apply --rollback`);
    throw found.marked ? rollbackUnfinished(found.mine) : stoppedApply(found.mine);
  }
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
// through a link (a link there is refused later, by the checks that read it).
async function assertOwnState(root: string, env: NodeJS.ProcessEnv): Promise<void> {
  const uid = process.getuid?.();
  if (uid === undefined || process.platform === 'win32') return;
  const realRoot = await realpath(root);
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
  const inState = await foreignOwned(state, uid, true);
  if (inState !== null) found.push({ path: state, uid: inState.uid, entry: inState.path });
  const within = (outer: string, abs: string) => abs === outer || abs.startsWith(`${outer}${path.sep}`);
  for (const rel of await createdFolders(root, realRoot, env, dir !== null && perUser === null)) {
    const abs = path.join(realRoot, ...rel.split('/'));
    const st = await lstat(abs).catch(() => null);
    if (st?.isDirectory() && st.uid !== uid && !found.some((o) => within(o.path, abs))) found.push({ path: abs, uid: st.uid });
  }
  if (found.length > 0) throw ownershipRefusal(found, uid, env);
}

// The folders the apply created for this repo's pending transaction, outermost first: the per-user record's `folders`. When
// that record can't be read (the per-user folder is another user's, so it isn't readable), every folder on the way to each
// path the journal's `pending` lists stands in for them: a run under sudo made the ones it created root's, and the caller
// names only those another user owns. Reads only; anything unreadable gives none.
async function createdFolders(root: string, realRoot: string, env: NodeJS.ProcessEnv, recordReadable: boolean): Promise<string[]> {
  const outermostFirst = (rels: Iterable<string>) => [...new Set(rels)].sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  if (recordReadable) {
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
  throw new PlanError('ownership', `.izzy-ds is ${what}; restore the folder, then run izzy-ds apply --rollback`);
}

// Round 4, row 1: every state file izzy-ds reads under `.izzy-ds` (the journal, the manifest, plan.json, plan.diff, the
// staging copies) must be a regular file or absent before it is read: through a link, the file read is another one, and
// the transaction would look like it had no pending, or another plan.
async function assertRegularStateFile(root: string, rel: string): Promise<void> {
  const abs = path.join(await resolveInside(root, '.'), ...rel.split('/'));
  const st = await lstat(abs).catch(() => null);
  if (st === null || st.isFile()) return;
  const what = st.isSymbolicLink() ? `a link to ${await realpath(abs).catch(() => 'nowhere (it dangles)')}` : 'not a regular file';
  throw new PlanError('ownership', `${rel} is ${what}; restore it, then run izzy-ds apply --rollback`);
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
async function writeCopy(root: string, id: string, p: string, data: Bytes, mode?: number | 'state'): Promise<string> {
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
  await writeFileSafe(root, copy, data, bits === undefined ? {} : { mode: bits });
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
  modes: z.record(z.string(), z.number().int().min(0).max(0o777)),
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
    modes: r.modes ?? {},
  });
// The record --adopt takes over from staging's copy of the steps, or null when there is none it can trust: absent, not a
// regular file, not JSON, another digest's, or naming a copy other than this transaction's own for a path.
async function readSteps(root: string, id: string): Promise<PendingRecord | null> {
  try {
    await assertStagingReal(root, id);
    const abs = path.join(await resolveInside(root, '.'), ...stepsFile(id).split('/'));
    if (!(await lstat(abs).catch(() => null))?.isFile()) return null;
    const json: unknown = JSON.parse(await readTextSafe(root, stepsFile(id)));
    const parsed = findPoisonedKey(json) === null ? stepsSchema.safeParse(json) : null;
    if (!parsed?.success || parsed.data.id !== id) return null;
    const t = parsed.data;
    const paths = Object.keys(t.backups).sort();
    if (!Object.entries(t.backups).every(([p, c]) => c === null || c === backupPath(id, p))) return null;
    if (prettyJson(Object.keys(t.base).sort()) !== prettyJson(paths)) return null;
    return { id, startedAt: t.startedAt, backups: t.backups, base: t.base, manifest: t.manifest, folders: t.folders, kit: t.kit, journal: t.journal, results: t.results, modes: t.modes, adopted: true };
  } catch {
    return null;
  }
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
// folder's mode and, as root, the owner.
async function writeJournal(root: string, journal: Journal, id: string): Promise<void> {
  await saveJournal(root, journal, tempNameFor(id, 'file', JOURNAL_PATH), process.platform === 'win32' ? undefined : 0o644);
  await stateModes(root, JOURNAL_PATH);
  await ownLikeFolder(root, JOURNAL_PATH);
}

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
const NO_COPY = 'izzy-ds made no copy of it before the apply';
const noCopy = (copy: string | null, p: string) =>
  copy === null ? `izzy-ds has no copy of ${p} from before the apply` : `${copy} doesn't hold the copy izzy-ds made of ${p} before applying`;
const cannotResume = (copy: string | null, p: string) =>
  new PlanError('tampered', `${noCopy(copy, p)}; izzy-ds resumes an apply only while it can still undo it, so it changed nothing; run izzy-ds apply --rollback`);
async function resumeCopies(root: string, record: PendingRecord): Promise<Map<string, Bytes | null>> {
  await assertStagingReal(root, record.id);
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
  const data = await readOrNull(root, copy).catch(() => null);
  if (data === null) return { missing: COPY_GONE };
  return sha256(data) === digest ? { bytes: data } : { missing: COPY_CHANGED };
}
async function rollbackCopies(root: string, record: PendingRecord): Promise<Map<string, Copy>> {
  await assertStagingReal(root, record.id);
  const copies = new Map<string, Copy>();
  for (const [p, copy] of Object.entries(record.backups)) {
    const expected = Object.hasOwn(record.base, p) ? record.base[p] : undefined;
    if (copy === null) copies.set(p, expected === null ? { bytes: null } : { missing: NO_COPY }); // O5: never taken for a created file
    else copies.set(p, await copyState(root, copy, expected));
  }
  return copies;
}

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
async function placeOf(root: string, p: string): Promise<{ dir: string; dev: string | null; ino: string | null; birth: string }> {
  const slash = p.lastIndexOf('/');
  const realRoot = await resolveInside(root, '.');
  const abs = await resolveInside(root, slash === -1 ? '.' : p.slice(0, slash));
  const st = await lstat(abs, { bigint: true }).catch(() => null);
  const isDir = st?.isDirectory() === true;
  return {
    dir: (abs === realRoot ? '.' : toRepoPath(realRoot, abs)).normalize('NFC'),
    dev: isDir ? String(st!.dev) : null,
    ino: isDir ? String(st!.ino) : null,
    birth: isDir ? String(st!.birthtimeNs) : '0', // round 7, row 1
  };
}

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
// and never through a symlink: a folder a link now leads elsewhere is left alone. writeFileSafe's temps under
// `.izzy-ds` (the journal's, the manifest's, the staging copies') are sweepState's, in izzy-ds's own folder.
async function removeDebris(root: string, record: PendingRecord, folders: boolean): Promise<void> {
  const realRoot = await resolveInside(root, '.');
  const created = folders ? (record.folders ?? []) : [];
  const parentOf = (rel: string) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '.');
  const within = (dir: string, name: string) => (dir === '.' ? name : `${dir}/${name}`);
  for (const p of Object.keys(record.backups)) {
    const dir = parentOf(p);
    if (!(await realFolder(realRoot, dir))) continue;
    const temp = within(dir, tempNameFor(record.id, 'file', p));
    if ((await lstat(path.join(realRoot, ...temp.split('/'))).catch(() => null))?.isFile()) await removeFileSafe(root, temp).catch(() => undefined);
  }
  for (const rel of record.folders ?? []) {
    const dir = parentOf(rel);
    if (!(await realFolder(realRoot, dir))) continue;
    const temp = path.join(realRoot, ...within(dir, tempNameFor(record.id, 'dir', rel)).split('/'));
    // rmdir removes only an empty folder (the WRITE_ALLOWLIST waiver), never one reached through a symlink
    if ((await lstat(temp).catch(() => null))?.isDirectory()) await rmdir(temp).catch(() => undefined);
  }
  for (const dir of created) {
    if (!(await realFolder(realRoot, dir))) continue;
    // only the folder the apply made, by its recorded identity (round 6, row 3): a folder put in its place, or one with no
    // record, stays, and foldersLeft lists it
    const st = await lstat(path.join(realRoot, ...dir.split('/')), { bigint: true }).catch(() => null);
    // 'unproven' (no birth time) too: rmdir removes only an empty folder, the bound round 8, row 3 sets for it
    const ours = st !== null && (['same', 'proven', 'unproven'].includes(recordedMatch(record, dir, idOf(st))) || (record.adopted === true && st.isDirectory()));
    if (!ours) continue;
    // rmdir removes only an empty folder (the WRITE_ALLOWLIST waiver): one something else was written to stays
    await rmdir(path.join(realRoot, dir)).catch(() => undefined);
  }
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
  return copyState(root, manifestCopy(record.id), record.manifest);
}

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
}
// Every state the apply itself left `p` in (`results`), or undefined for a record from before round 8.
const resultsOf = (record: PendingRecord, p: string): (string | null)[] | undefined =>
  record.results !== undefined && Object.hasOwn(record.results, p) ? record.results[p] : undefined;

// Puts every touched path back as its copy holds it (a null copy: the path didn't exist, so it is removed), then the
// manifest. Every copy is checked before anything is written. Only paths that differ are written, each on its own, and
// every path the record has is accounted for (review I-3; round 3, row 6). Each path's outcome is decided first, from its
// bytes (round 9, row 2), and only a write or a delete checks the folders it goes through:
// - nothing to do: it holds its bytes from before the apply, or the file the apply created is gone;
// - after a stop (`afterStop`: `--rollback`, or an apply finishing an interrupted rollback), a conflict when it holds no
//   state the apply itself left it in (`results`): the team changed it since, so it is kept as it is, listed with its
//   copy from before the apply, or as one the apply had created (round 8, row 2; round 9, row 5; design §9.6);
// - otherwise it is reverted or deleted, unless that would go through a folder that isn't the recorded one (one that is
//   gone, swapped, made again, a link, or resolves elsewhere, out of the repo or into `.git`, `node_modules` or izzy-ds's
//   state), or the path itself is now a folder or a link. Then nothing is written or removed there. After a stop the path
//   is kept, listed with the reason and its copy from before the apply, and the rollback finishes the rest (round 10,
//   row 1). A rollback in the process that applied saw every write: it lists the path in `left`, and
//   `izzy-ds apply --rollback` then finishes it.
async function restore(root: string, record: PendingRecord, copies: ReadonlyMap<string, Copy>, manifest: Copy | undefined, afterStop: boolean): Promise<Restored> {
  const restored: string[] = [];
  const left: string[] = [];
  const kept: Kept[] = [];
  const copyOf = (p: string, data: Bytes | null) => (data === null ? null : p === MANIFEST_PATH ? manifestCopy(record.id) : (record.backups[p] ?? backupPath(record.id, p)));
  const realRoot = await resolveInside(root, '.');
  // 'done' when nothing is to be written; throws the content guard's refusal in the process that applied
  const decide = (p: string, data: Bytes | null, current: Bytes | null): 'done' | 'act' => {
    if (digestOf(current) === digestOf(data)) return 'done';
    const results = resultsOf(record, p);
    if (results === undefined || results.includes(digestOf(current))) return 'act';
    if (afterStop) {
      kept.push({ path: p, why: null, copy: copyOf(p, data) });
      return 'done';
    }
    // The content guard (round 7, row 1(b), on any file system): a file at a path that was absent when the apply began
    // is deleted only when it holds what a step of the plan wrote there; anything else is someone else's. Its known
    // limit (round 8, row 5): a team file holding exactly the bytes the apply wrote, at a path the apply created, can't be
    // told apart from the apply's own, and is deleted as the apply's. Its siblings, the placed-folder limit with no birth
    // time (round 9, row 1) and the re-made begin-time folder limit (round 10, row 2), are at samePlaced and sameId.
    if (data === null) throw new PlanError('invalid', "it isn't the file the apply wrote");
    return 'act';
  };
  // Round 12, row 2: a path whose copy can't be used is decided from the file alone, and never refused over: nothing to do
  // when it holds its version from before the apply; a conflict when it holds no state the apply left it in; otherwise it
  // is kept as it is (after a stop) or listed (in the process that applied), with the reason
  const unputtable = async (p: string, missing: string, before: string | null | undefined) => {
    const now = await readOrNull(root, p).then(
      (b) => ({ digest: digestOf(b) }),
      () => null,
    );
    if (now !== null && before !== undefined && now.digest === before) return;
    const results = resultsOf(record, p);
    const team = now !== null && results !== undefined && !results.includes(now.digest);
    if (afterStop) kept.push(team ? { path: p, why: null, copy: null, note: missing } : { path: p, why: missing, copy: null });
    else left.push(`${p}: ${missing}`);
  };
  const put = async (p: string, c: Copy, before: string | null | undefined) => {
    if ('missing' in c) return unputtable(p, c.missing, before);
    const data = c.bytes;
    try {
      // the bytes first: reading changes nothing, and a path that needs nothing, or is the team's, needs no folder of the
      // apply's (round 9, row 2). One that can't be read here (it leads out of the repo) is decided after the checks
      const early = await readOrNull(root, p).then(
        (b) => ({ bytes: b }),
        () => null,
      );
      if (early !== null && decide(p, data, early.bytes) === 'done') return;
      // round 16: an adopted record carries no folder identities, so a link anywhere on the path gets nothing written or
      // removed through it (the reason gets the link named, below)
      if (record.adopted === true && (await linkNote(root, p)) !== '') throw new Error('a folder on its path is a link');
      // where the path leads now, before anything is written through it (round 2, I-1): a folder that resolves elsewhere
      // than when the apply began (a link a run step swapped in) gets nothing, a created file included. Compared exactly,
      // never folded, and by device and inode too (round 3, row 1)
      const place = await placeOf(root, p);
      const real = place.dir === '.' ? p.slice(p.lastIndexOf('/') + 1) : `${place.dir}/${p.slice(p.lastIndexOf('/') + 1)}`;
      const recorded = record.real !== undefined && Object.hasOwn(record.real, p) ? record.real[p] : undefined;
      // a folder the apply created is compared by its identity below, not by its spelling (round 6, row 2)
      if (recorded !== undefined && recorded.dev !== null) {
        if (place.dir !== recorded.dir) throw new Error(`it now resolves to ${real}, not to the folder it was in when the apply began`);
        // nothing is made again (round 10, row 1): a folder that is gone can't be the one recorded
        if (place.dev === null && (await lstat(await resolveInside(root, p.slice(0, p.lastIndexOf('/')))).catch(() => null)) === null) throw new Error(`its folder ${recorded.dir} is gone`);
        if (place.dev !== recorded.dev || place.ino !== recorded.ino) throw new Error(`its folder ${recorded.dir} isn't the one that was there when the apply began`);
      }
      if (recorded !== undefined && recorded.dev === null) {
        // the folder didn't exist when the apply began (round 4, row 3): every segment must still be the one recorded, by
        // its identity whatever its spelling (round 6, row 2), and a folder the apply created is never a link (an
        // NFD-named sibling's link keeps the NFC-normalised path). Nothing is deleted into a folder the apply has no record
        // of making: foldersLeft lists it
        for (const [rel, now] of await segmentIds(root, p)) {
          const match = recordedMatch(record, rel, now);
          if (match === 'same' || match === 'proven') continue;
          if (match === 'other') throw new Error(notTheOne(record, rel));
          if (match === 'unplaced') throw new Error(notPlaced(rel));
          // 'unproven' (no birth time, round 8, row 3): the apply writes nothing into a folder before it marks it placed,
          // so a file at `p` in it isn't the apply's; with none, there is nothing to undo, and an empty folder goes
          if (match === 'unproven' && (await lstat(path.join(realRoot, ...p.split('/'))).catch(() => null)) !== null) throw new Error(notPlaced(rel));
          if (madeByPlan(record, rel)) return; // 'unrecorded' or 'unproven': nothing is deleted into it
          if (now.link) throw new Error(`its folder ${rel} isn't the one that was there when the apply began`);
        }
      }
      if (record.kit?.includes(p) && !(await kitPathTrusted(root, p))) throw new Error('a symlinked folder leads this kit file elsewhere');
      // the manifest is izzy-ds's own state file, under a `.izzy-ds` assertStagingReal found no link at
      if (p !== MANIFEST_PATH && isStatePath(real)) throw new Error(`it now resolves to ${real}, where izzy-ds restores nothing`);
      // the path itself (round 10, row 1): a folder or a link the team put there gets nothing written or removed through it
      const leaf = await lstat(path.join(realRoot, ...p.split('/'))).catch(() => null);
      if (leaf?.isSymbolicLink()) throw new Error('it is now a link');
      if (leaf?.isDirectory()) throw new Error('it is now a folder');
      const current = early !== null ? early.bytes : await readOrNull(root, p);
      if (early === null && decide(p, data, current) === 'done') return;
      if (data === null) await removeFileSafe(root, p);
      else {
        // round 15, row 5: with its mode when the apply began, whatever the umask (a file the apply deleted is made again)
        const bits = process.platform === 'win32' || record.modes === undefined || !Object.hasOwn(record.modes, p) ? undefined : record.modes[p];
        await writeFileSafe(root, p, data, { temp: tempNameFor(record.id, 'file', p), ...(bits === undefined ? {} : { mode: bits }) });
        await ownLikeFolder(root, p); // round 12, row 1(c)
      }
      restored.push(p);
    } catch (e) {
      // every path the record has is accounted for: one that can't be put back is kept after a stop (round 10, row 1), or
      // left in the process that applied, with the reason, a created file whose folder now leads out of the repo included
      const why = `${messageOf(e)}${await linkNote(root, p).catch(() => '')}`;
      if (afterStop) kept.push({ path: p, why, copy: copyOf(p, data) });
      else left.push(`${p}: ${why}`);
    }
  };
  for (const [p, c] of copies) await put(p, c, Object.hasOwn(record.base, p) ? record.base[p] : undefined);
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
async function rollBack(root: string, record: PendingRecord, journal: Journal, env: NodeJS.ProcessEnv, afterStop: boolean): Promise<Restored> {
  if (record.kept !== undefined) return finishCleanUp(root, record, journal, env, { restored: [], left: [], kept: record.kept });
  // durably marked first (round 3, row 4): a run killed during the restores leaves a journal a later apply or --rollback
  // finishes rolling back, never one it resumes as if the restored steps were still done
  // every copy is looked at first (round 12, row 2: none is refused over; restore decides each path from its file)
  const copies = await rollbackCopies(root, record);
  const manifest = await rollbackManifest(root, record);
  if (journal.pending !== null && journal.pending.rollingBack !== true) {
    journal = { ...journal, pending: { ...journal.pending, rollingBack: true } };
    await writeJournal(root, journal, record.id);
  }
  // round 12, row 3: with no journal `pending` (lost, or never saved), the record is marked rolling back instead, before
  // any restore, so no apply starts a fresh transaction over a rollback under way
  if (journal.pending === null && record.rollingBack !== true) record = await markRecord(root, record, env, { rollingBack: true });
  const outcome = await restore(root, record, copies, manifest, afterStop);
  await removeDebris(root, record, true);
  for (const { path: rel, why } of await foldersLeft(root, record)) {
    if (afterStop) outcome.kept.push({ path: rel, why, copy: null });
    else outcome.left.push(`${rel}: ${why}; izzy-ds left it as it is`);
  }
  if (outcome.left.length > 0) return outcome;
  return finishCleanUp(root, await markRolledBack(root, record, env, outcome.kept), journal, env, outcome);
}

// Round 11, row 3: the full kept list, every item with its reason and its copy, written durably in the per-user record
// before anything else of the clean-up changes (the record is written in full, synced, and renamed into place).
async function markRolledBack(root: string, record: PendingRecord, env: NodeJS.ProcessEnv, kept: readonly Kept[]): Promise<PendingRecord> {
  return markRecord(root, record, env, { kept: kept.map((k) => ({ path: k.path, why: k.why, copy: k.copy, ...(k.note === undefined ? {} : { note: k.note }) })) });
}
// The record of this transaction, with `mark` added, written durably (the same write as every record update).
async function markRecord(root: string, record: PendingRecord, env: NodeJS.ProcessEnv, mark: Pick<PendingRecord, 'kept' | 'rollingBack'>): Promise<PendingRecord> {
  const next: PendingRecord = { ...record, ...mark };
  await updateRecords(root, env, (all, realRoot) => {
    if (all.get(realRoot)?.id === record.id) all.set(realRoot, next);
  });
  return next;
}

// The clean-up of a rollback whose restores are done (round 11, row 3), in an order that leaves every stop in it
// recognisable by the record markRolledBack marked first:
// 1. kept.txt, when a kept path has a version from before the apply: the staging folder stays for the team;
// 2. the journal's `pending` cleared (a journal this transaction created goes with it, round 2, M-1; one that was there
//    keeps its entries. If that save fails, `pending` stays on disk marked rolling back, and --rollback finishes it, round
//    4, row 5);
// 3. the sweep of staging and of `.izzy-ds`'s debris;
// 4. the record dropped, last.
// A stop before 4 leaves the marked record: the next --rollback (or an apply finishing the rollback) does 1 to 4 again
// and reports the recorded list, and an apply refuses until it has. After 4 the rollback is over.
async function finishCleanUp(root: string, record: PendingRecord, journal: Journal, env: NodeJS.ProcessEnv, outcome: Restored): Promise<Restored> {
  // the staging folder is kept only for a kept path with a version from before the apply (round 9, row 5: a file the
  // apply created has none), and only while it is there: a copy the team deleted since isn't made again
  if (outcome.kept.some((k) => k.copy !== null) && (await stagingExists(root, record.id))) {
    await assertStagingReal(root, record.id);
    await writeFileSafe(root, keptMarker(record.id), keptNote(record.id, await presentKept(root, record, outcome.kept)), { temp: tempNameFor(record.id, 'file', keptMarker(record.id)) });
    await ownPathLikeFolder(root, keptMarker(record.id));
  }
  try {
    if (record.journal === null && journal.entries.length === 0) await removeFileSafe(root, JOURNAL_PATH);
    else {
      await writeJournal(root, { ...journal, pending: null }, record.id);
    }
  } catch (e) {
    throw new ApplyError(`rolling back finished, but the journal couldn't be saved (${messageOf(e)}); run izzy-ds apply --rollback`, { stepIndex: null, restored: outcome.restored, ran: [] });
  }
  await sweepState(root, null, [record.id], env);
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
  const copy = k.copy !== null ? `. The version from before the apply is ${k.copy}` : k.note !== undefined ? `. ${sentence(k.note)}` : '';
  if (k.why === null) {
    return k.copy === null && k.note === undefined
      ? `${k.path}: changed since the apply stopped; izzy-ds kept your version (the apply had created it)`
      : `${k.path}: changed since the apply stopped; izzy-ds kept your version${copy}`;
  }
  return `${k.path}: ${k.why}; izzy-ds left it as it is${copy}`;
};
// Round 12, row 8: the kept list as it stands when it is printed: a copy that is gone since (the team deleted staging after
// the list was recorded) is named as gone, never as a version to find. Round 13, row 6: a copy is only what copyState
// takes for one, a regular file holding the bytes staged for that path; anything else there (a folder, a link, a file the
// team changed) is named as changed.
async function presentKept(root: string, record: PendingRecord, kept: readonly Kept[]): Promise<Kept[]> {
  const out: Kept[] = [];
  for (const k of kept) {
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
const keptNote = (id: string, kept: readonly Kept[]) =>
  `izzy-ds left these as they are when it rolled back an apply that had stopped; delete ${stagingDir(id)} once you no longer need the versions from before the apply\n` +
  kept.map((k) => `- ${keptLine(k)}\n`).join('');

// Round 14, row 4: what a run says besides its result, each once: a staging folder no record of this user's claims. The
// sink is the run's own (applyPlan's and rollbackPending's `note`), carried through its calls.
const notes = new AsyncLocalStorage<{ seen: Set<string>; note: ((s: string) => void) | undefined }>();
function noteOnce(s: string): void {
  const sink = notes.getStore();
  if (sink === undefined || sink.seen.has(s)) return;
  sink.seen.add(s);
  sink.note?.(s);
}
// Round 16: never an invitation to delete a staging folder that holds copies; --adopt is its way out.
const unclaimed = (id: string) =>
  `${stagingDir(id)} holds copies from an apply that no record of this user's claims; if no izzy-ds run (here, in a container or on another machine) ` +
  'has it pending, run izzy-ds apply --rollback --adopt';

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
async function sweepState(root: string, keep: string | null, ids: readonly string[], env: NodeJS.ProcessEnv): Promise<void> {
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
    const owner = await readOwner(root, id);
    if (owner !== null && ('unreadable' in owner || me === null || (await ownerOf(root, owner, me, id, false, env)).kind !== 'me')) others.add(id);
    else noteOnce(unclaimed(id));
  }
  const swept = new Set([...ids, ...(await plansMadeHere(root, env))].filter((id) => !others.has(id)));
  for (const id of swept) await sweepTemps(id);
  if (staged === null) return;
  for (const id of gone) await removeStagingDir(root, id);
  // rmdir removes only an empty folder (the WRITE_ALLOWLIST waiver)
  await rmdir(path.join(realRoot, STAGING_ROOT)).catch(() => undefined);
}

// The success clean-up, also run for a plan the journal already lists (a run killed before it finished, round 2, M-1):
// the staging copies while the per-user record still claims them (round 14, row 4), then the record, then plan.diff and
// plan.json last, so a kill before the end leaves the plan for the next run to finish the clean-up with.
// `claimed`: this run's per-user record holds `digest` (an apply that has just finished, or one whose record is still here).
async function cleanUpApplied(root: string, digest: string, env: NodeJS.ProcessEnv, claimed: boolean): Promise<void> {
  await sweepState(root, null, claimed ? [digest] : [], env);
  await updateRecords(root, env, (all, realRoot) => {
    if (all.get(realRoot)?.id === digest) all.delete(realRoot);
  });
  await removeFileSafe(root, PLAN_DIFF_PATH);
  await removeFileSafe(root, PLAN_PATH);
}

// The in-process rollback's report of what it couldn't put back. Its way out is `izzy-ds apply --rollback`, which after a
// stop always finishes, keeping and listing what it can't safely undo (round 10, row 1).
const leftMessage = (outcome: Restored): string =>
  `${outcome.restored.length === 0 ? 'it restored nothing' : `it restored ${outcome.restored.join(', ')}`} but couldn't restore ${outcome.left.join('; ')}; run izzy-ds apply --rollback`;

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
    if (step.kind === 'delete' && digestOf(before) !== step.digest) throw inconsistent();
    const after = stepResult(step, before, i);
    state.set(p, after);
    return { path: p, before, after };
  });
}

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
async function assertResumable(root: string, plan: Plan, expected: readonly (Expected | null)[]): Promise<void> {
  for (const [p, want] of Object.entries(plan.base)) {
    let now: string | null;
    try {
      now = digestOf(await readOrNull(root, p));
    } catch (e) {
      throw new PlanError('stale', `${p} changed while the apply was interrupted (${messageOf(e)}); run izzy-ds apply --rollback, then plan again`);
    }
    if (now === want || expected.some((e) => e?.path === p && digestOf(e.after) === now)) continue;
    throw new PlanError('stale', `${p} changed while the apply was interrupted; run izzy-ds apply --rollback, then plan again`);
  }
}

// Adds states the apply itself left paths in to `results` (round 8, row 2), in the per-user record, synced, before the
// state is written (record before write, as for folders): only when one isn't recorded yet.
async function recordResults(root: string, record: PendingRecord, env: NodeJS.ProcessEnv, states: Iterable<[string, string | null]>): Promise<PendingRecord> {
  const added: Record<string, (string | null)[]> = {};
  for (const [p, now] of states) {
    const known = added[p] ?? resultsOf(record, p) ?? [];
    if (!known.includes(now)) added[p] = [...known, now];
  }
  if (Object.keys(added).length === 0) return record;
  const next: PendingRecord = { ...record, results: { ...(record.results ?? {}), ...added } };
  await updateRecords(root, env, (all, realRoot) => {
    if (all.get(realRoot)?.id === record.id) all.set(realRoot, next);
  });
  return next;
}

// After a run step's command exits, whatever its exit code (rounds 8 and 9): the state it left each journaled file and the
// manifest in is one the apply itself left them in, so a rollback after a later stop reverts it rather than taking it for
// the team's edit. A run killed while the command runs records nothing, so what it changed is a conflict, kept.
async function recordRunResults(root: string, record: PendingRecord, env: NodeJS.ProcessEnv): Promise<PendingRecord> {
  const now: [string, string | null][] = [];
  for (const p of Object.keys(record.results ?? {})) {
    try {
      now.push([p, digestOf(await readOrNull(root, p))]);
    } catch {
      // its folder now leads where izzy-ds reads nothing: a rollback leaves it, with the reason
    }
  }
  return recordResults(root, record, env, now);
}

async function runStep(ctx: Context, step: RunStep): Promise<void> {
  assertRunAllowed(step.command, ctx.compat, ctx.plan.packageManager, ctx.plan.packageDir, ctx.plan.command);
  await assertPlanAllowed(ctx.root, ctx.plan.command, [step], ctx.journal, ctx.links);
  for (const p of runPathArgs(step.command)) await resolveInside(ctx.root, p); // a path argument stays inside the repo
  const { code, stderr } = await ctx.runner(step.command, { cwd: ctx.root });
  if (code !== 0) {
    const tail = stderr.trim().slice(-2000);
    throw new Error(`${step.command.join(' ')} exited with code ${code}${tail === '' ? '' : `: ${tail}`}`);
  }
}

// Writes (or, for null, removes) a file step's result. Right before it, the step's ownership is checked again with
// its folder resolved as it is now (the Note for Task 3: writeFileSafe only checks the folder didn't change since its
// own lookup, not what class it is in). Each folder it needs is checked against the record first, and, for a write, made
// and recorded when missing (checkFolders); the record as it is after that.
async function writeStep(ctx: Context, step: FileStep, after: Bytes | null, record: PendingRecord, env: NodeJS.ProcessEnv): Promise<PendingRecord> {
  await assertPlanAllowed(ctx.root, ctx.plan.command, [step], ctx.journal, ctx.links);
  const p = stepPath(step)!;
  if (after === null) {
    record = await checkFolders(ctx.root, record, env, p, false);
    await removeFileSafe(ctx.root, p);
    return record;
  }
  record = await checkFolders(ctx.root, record, env, p, true);
  await writeFileSafe(ctx.root, p, after, { temp: tempNameFor(record.id, 'file', p) });
  await ownLikeFolder(ctx.root, p);
  return record;
}

async function context(root: string, plan: Plan, journal: Journal, opts?: Partial<ApplyOptions>): Promise<Context> {
  return {
    root,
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
  await withApplyLock(await realpath(root), env, () => startTransaction(root, plan, env));
}

// beginTransaction under a lock the caller holds: the staging folder is removed only once the lock is taken, so a
// concurrent apply's copies are never deleted (review I-4).
async function startTransaction(root: string, plan: Plan, env: NodeJS.ProcessEnv): Promise<void> {
  const journal = await loadJournal(root);
  if (journal.pending) throw new PlanError('pending', `an apply is already pending (${journal.pending.id}); run izzy-ds apply to finish it or izzy-ds apply --rollback`);
  // a fresh transaction never starts over a rollback stopped in its clean-up (round 11, row 3)
  const leftover = await recordNow(root, env);
  if (leftover?.kept !== undefined || leftover?.rollingBack === true) throw rollbackUnfinished(leftover.id);
  // the versions a rollback kept are the team's to delete, never written over by this plan's copies (round 8, row 2)
  if (await isKept(root, plan.digest)) {
    throw new PlanError('invalid', `${stagingDir(plan.digest)} holds the versions from before an earlier apply of this plan, which a rollback kept; delete it once you no longer need them, then apply again`);
  }
  // temp files an earlier run left (round 2, M-1); no staging folder: none is this run's yet (round 14, row 4)
  await sweepState(root, null, [], env);
  const journalBefore = digestOf(await readOrNull(root, JOURNAL_PATH));
  const real: [string, { dir: string; dev: string | null; ino: string | null; birth: string }][] = [];
  const segments = new Map<string, SegmentId>();
  for (const p of Object.keys(plan.base)) {
    const place = await placeOf(root, p);
    real.push([p, place]);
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
  const final = new Map<string, Bytes | null>();
  for (const e of expectations(plan, initial)) {
    if (e === null) continue;
    add(e.path, digestOf(e.after));
    final.set(e.path, e.after);
  }
  const manifest = await readOrNull(root, MANIFEST_PATH);
  if (manifest !== null) modes.set(MANIFEST_PATH, ((await lstat(path.join(await resolveInside(root, '.'), ...MANIFEST_PATH.split('/'))).catch(() => null))?.mode ?? 0o644) & 0o777);
  add(MANIFEST_PATH, digestOf(manifest));
  add(MANIFEST_PATH, sha256(manifestText(manifestAfter(parseManifest(manifest === null ? null : text(manifest)), plan, final, plan.kitVersion))));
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
    kit: plan.steps.flatMap((st) => (st.kind === 'create' && st.owner === 'kit' ? [st.path] : [])),
    journal: journalBefore,
    results: Object.fromEntries([...results].map(([p, ds]) => [p, [...ds]])),
    modes: Object.fromEntries(modes),
  };
  // Round 14, row 4: the per-user record first, before any staging folder exists, so every one this run makes is claimed
  // by its record, which a sweep alone trusts (a stop before the copies are all made leaves a record whose files are as the
  // plan saw them: --rollback restores nothing and finishes). Then who begins it (round 13, row 1(a); round 14, row 3: with
  // its name and gid) in owner.json, before any copy, then the copies, then the journal's `pending`, the same owner in it.
  await updateRecords(root, env, (all, realRoot) => void all.set(realRoot, record));
  // round 15, row 3: with the per-user folder's identity now that its record is in it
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
    await writeCopy(root, plan.digest, '.izzy-ds/owner.json', bytes(ownerJson(plan.digest, owner)), 'state');
  }
  // round 16: staging's copy of the steps, before any step, so --adopt (and this owner, its journal lost) can roll it back
  await writeCopy(root, plan.digest, '.izzy-ds/transaction.json', bytes(stepsJson(record)), 'state');
  for (const [p, copy] of backups) if (copy !== null) await writeCopy(root, plan.digest, p, initial.get(p)!, modes.get(p));
  if (manifest !== null) await writeCopy(root, plan.digest, MANIFEST_PATH, manifest, modes.get(MANIFEST_PATH));
  await writeJournal(root, { ...journal, pending: { id: plan.digest, startedAt, done: [], backups: record.backups, ...(owner ?? {}) } }, plan.digest);
}

/**
 * Applies step `index` of `plan` as applyPlan does, without recording it done: for the crash tests, which call it
 * between beginTransaction and applyPlan to stand in for a run killed before its journal save.
 */
export async function applyStepAt(root: string, plan: Plan, index: number, opts?: ApplyOptions): Promise<void> {
  const step = plan.steps[index];
  if (step === undefined) throw new RangeError(`the plan has no step ${index}`);
  const env = opts?.env ?? process.env;
  await withApplyLock(await realpath(root), env, async () => {
    const journal = await loadJournal(root);
    if (journal.pending === null) throw new PlanError('pending', 'applyStepAt runs a step of a pending transaction; call beginTransaction first');
    const record = await recordOf(root, journal.pending, env);
    const ctx = await context(root, plan, journal, opts);
    if (step.kind === 'run') {
      await assertNoCommittedNodeModules(root, step.command);
      return runStep(ctx, step);
    }
    await writeStep(ctx, step, stepResult(step, await readOrNull(root, stepPath(step)!), index), record, env);
  });
}

/**
 * Rolls back the journal's pending transaction from its staged copies, when this machine started it (otherwise
 * PlanError('pending'), and nothing changes), and clears it. The restored paths; [] when nothing is pending.
 */
export async function rollbackPending(root: string, env: NodeJS.ProcessEnv = process.env, opts: { note?: (s: string) => void } = {}): Promise<string[]> {
  return notes.run({ seen: new Set(), note: opts.note }, () => rollbackRun(root, env));
}
async function rollbackRun(root: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  await assertMayRun(root, env); // rounds 11 and 12: before the lock, which is a write too
  return withApplyLock(await realpath(root), env, () => rollbackLocked(root, env));
}

/**
 * Round 16: `izzy-ds apply --rollback --adopt`, the way out where a transaction's record is lost (`lost`: this uid's, its
 * record no longer holding it, its folder gone, replaced or refused), or its starter can't be reached here (`other`
 * unreachable: a container's root on Docker Desktop, another machine), or its record can't be read (`unreadable`). Before
 * any write: what is pending, as rule 1(b) decides it (a starter that can be reached finishes it itself: that refusal is
 * given again); no live run holding the lock in the recorded folder, where it can be read, nor this run's; root's rule (a),
 * with no exception; mayUse on this run's own per-user folder; round 11's ownership pre-check. Then it takes the transaction
 * over: the record staging's copy of the steps holds (readSteps) is written into this run's own record, and the rollback
 * runs as any --rollback (rollbackLocked, under this run's lock): team edits kept and listed, no link followed, a missing or
 * changed copy kept and listed, the kept list recorded before the journal is cleared. With no copy of the steps it can trust,
 * nothing is restored: each copy is named with its path, and the staging folder is left. Already this run's: the rollback,
 * as it is. Nothing pending: as --rollback. The restored paths.
 */
export async function adoptPending(root: string, env: NodeJS.ProcessEnv = process.env, opts: { note?: (s: string) => void } = {}): Promise<string[]> {
  return notes.run({ seen: new Set(), note: opts.note }, async () => {
    const found = await pendingHere(root, env);
    let id: string | null;
    if (found !== null && 'mine' in found) {
      // this run's own, unless the journal's `pending` records no starter (from before round 13) and no record holds it
      if (found.held === 'record' || (await recordHere(root, env)).record?.id === found.mine) return rollbackRun(root, env);
      id = found.mine;
    } else if (found !== null) {
      const d = found.decision;
      if (d === undefined || found.id === undefined || (d.kind === 'other' && d.reachable)) throw found.other; // its starter can finish it
      id = found.id;
    } else id = await unclaimedStaging(root);
    if (id === null) return rollbackRun(root, env);
    const realRoot = await realpath(root);
    // no live run of its starter holds the lock in the recorded folder, where that folder is one its uid may use (row 3:
    // nothing in a folder mayUse refuses is ever named) and can be read
    const theirs = found !== null && 'other' in found ? found : null;
    const owner = theirs?.owner;
    if (owner?.stateDir !== undefined && theirs?.decision?.kind !== 'unreadable' && (await refusedFor(owner.stateDir, owner.uid)) === null) {
      await assertNotApplying(realRoot, { XDG_CONFIG_HOME: path.dirname(owner.stateDir) });
    }
    await assertNotApplying(realRoot, env);
    const uid = process.platform === 'win32' ? undefined : process.getuid?.();
    if (uid !== undefined) await assertMayWrite(root, env, uid);
    const taken = id;
    return withApplyLock(realRoot, env, async () => {
      const record = await readSteps(root, taken);
      if (record === null) throw await noSteps(root, taken);
      await updateRecords(root, env, (all, key) => {
        const there = all.get(key);
        if (there !== undefined && there.id !== taken) throw new PlanError('pending', `this user's izzy-ds records another apply here (${there.id}); run izzy-ds apply --rollback, then --adopt again`);
        all.set(key, record);
      });
      return rollbackLocked(root, env);
    });
  });
}
// The one staging folder no record and no owner.json claims (not kept, not of an applied plan), for --adopt with nothing
// else pending; null when there is none. More than one is refused, naming them: izzy-ds can't tell which to take over.
async function unclaimedStaging(root: string): Promise<string | null> {
  const realRoot = await realpath(root);
  if (!(await realFolder(realRoot, '.izzy-ds')) || !(await realFolder(realRoot, STAGING_ROOT))) return null;
  const journal = await loadJournal(root).catch(() => null);
  const found: string[] = [];
  for (const name of (await readdir(path.join(realRoot, STAGING_ROOT)).catch(() => [] as string[])).sort()) {
    const id = `sha256:${name}`;
    if (!DIGEST_PATTERN.test(id) || journal?.entries.some((e) => e.id === id) === true || (await isKept(root, id))) continue;
    if ((await readOwner(root, id)) === null) found.push(id);
  }
  if (found.length > 1) {
    throw new PlanError('pending', `${found.map(stagingDir).join(', ')} each hold copies from an apply no record of this user's claims; izzy-ds takes over one only when it is the only one, so nothing was changed`);
  }
  return found[0] ?? null;
}
// Round 16: staging holds copies but no copy of the steps izzy-ds can trust (lost with the journal, or from before round 16):
// nothing is restored, each copy is named with the path it belongs to, and the folder is never swept. It is marked kept
// (kept.txt, with the same list and no invitation to delete it), so it no longer blocks every run with a way out that can't
// finish; its copies stay for the team.
async function noSteps(root: string, id: string): Promise<PlanError> {
  const realRoot = await resolveInside(root, '.');
  const copies = Object.entries(await copiesIn(realRoot, id)).map(([p, c]) => `${c} is ${p}'s version from before the apply`);
  const said =
    `${stagingDir(id)} holds copies from an apply (${id}) but no record of its steps, so izzy-ds can't tell these files from team edits, and restored nothing: ` +
    `${copies.length === 0 ? 'it holds none' : copies.join('; ')}; izzy-ds keeps this folder, never deletes it, and no longer counts it as pending`;
  await assertStagingReal(root, id);
  await writeFileSafe(root, keptMarker(id), `${said}\n`, { temp: tempNameFor(id, 'file', keptMarker(id)) });
  await ownPathLikeFolder(root, keptMarker(id));
  return new PlanError('pending', said);
}

async function rollbackLocked(root: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  await assertStateFilesReal(root); // round 3, row 2 and round 4, row 1: never read state, or drop the record, through a link
  // a journal that doesn't parse names its way out (round 10, row 1): the journal as it was, then this rollback again
  const journal = await loadJournal(root).catch((e: unknown) => {
    throw e instanceof PlanError && e.code === 'invalid' ? new PlanError('invalid', `${e.message}; restore it, then run izzy-ds apply --rollback`) : e;
  });
  if (journal.pending === null) {
    // No journal `pending`. A per-user record of this repo's is either an applied plan's (the journal lists it), or a
    // transaction whose `pending` never reached the journal or was lost since: the record is written only once every
    // copy is staged, so it is rolled back from the record, which is trusted, unlike repo content. A record is dropped
    // only once its staging folder is gone (round 3, row 2). Then debris is swept (round 2, M-1).
    // A record marked with its kept list is a rollback stopped in its clean-up (round 11, row 3): rollBack finishes that
    // clean-up and the list is reported again, whether or not its staging folder was swept yet.
    const record = await ownRecord(root, env);
    if (record !== null && (record.kept !== undefined || record.rollingBack === true || (!journal.entries.some((e) => e.id === record.id) && (await stagingExists(root, record.id))))) {
      return finishedAfterStop(root, record, await rollBack(root, record, journal, env, true));
    }
    await sweepState(root, null, record === null ? [] : [record.id], env);
    // always through the record lock, so a dead run's lock and its leftovers there are swept too (round 2, M-1)
    await updateRecords(root, env, (all, realRoot) => {
      if (record !== null) all.delete(realRoot);
    });
    return [];
  }
  const record = await recordOf(root, journal.pending, env);
  return finishedAfterStop(root, record, await rollBack(root, record, journal, env, true));
}

// An apply while a rollback's clean-up is unfinished (its record marked, the journal's `pending` cleared): --rollback
// finishes it (round 11, row 3).
const rollbackUnfinished = (id: string) => new PlanError('pending', `the rollback of the apply ${id} stopped before it finished; run izzy-ds apply --rollback`);
// Round 13, row 3: an apply or a planning run while this user's per-user record holds a transaction the journal no longer
// lists as pending (its `pending` lost, or a begin stopped before it saved it): --rollback finishes it from the record, so no
// stale plan, nor a fresh one, starts over its copies.
const stoppedApply = (id: string) => new PlanError('pending', `the apply ${id} stopped before it finished; run izzy-ds apply --rollback`);

// A rollback after a stop always finishes (round 10, row 1); what it kept is reported (round 8, row 2).
async function finishedAfterStop(root: string, record: PendingRecord, outcome: Restored): Promise<string[]> {
  if (outcome.kept.length > 0) throw new ApplyError(`the rollback finished, but ${keptList(record.id, await presentKept(root, record, outcome.kept))}`, { stepIndex: null, restored: outcome.restored, ran: [] });
  return outcome.restored;
}

// The manifest once the plan is applied: every kit create's digest and source, kit deletes dropped, and every managed
// block the plan wrote at the digest of what it holds now (an emptied block is dropped).
function manifestAfter(manifest: KitManifest, plan: Plan, final: ReadonlyMap<string, Bytes | null>, version: string): KitManifest {
  const files = new Map(Object.entries(manifest.files));
  const blocks = new Map(Object.entries(manifest.blocks));
  for (const step of plan.steps) {
    if (step.kind === 'create' && step.owner === 'kit') files.set(step.path, { digest: sha256(step.contents), source: step.source ?? null });
    if (step.kind === 'delete' && final.get(step.path) === null) files.delete(step.path);
    if (step.kind === 'managed-block') {
      const now = final.get(step.path) ?? null;
      const found = now === null ? null : findBlock(text(now), step.path, step.marker);
      if (found) blocks.set(blockKey(step.path, step.marker), blockDigest(found.content));
      else blocks.delete(blockKey(step.path, step.marker));
    }
  }
  return { version: 1, kit: version, files: Object.fromEntries(files), blocks: Object.fromEntries(blocks) };
}

// The journal entry: the plan's integration edits (set-platform-config included, as an edit of the config), the
// commands it ran, and every path absent at plan time that is present now (`created`, whatever step made it: a create,
// a managed block's new host, an integrate from '') or present at plan time and gone now (`deleted`).
async function journalEntry(root: string, plan: Plan, expected: readonly (Expected | null)[], appliedAt: string): Promise<JournalEntry> {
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
  for (const [p, was] of Object.entries(plan.base)) {
    const now = digestOf(await readOrNull(root, p));
    if (was === null && now !== null) created.push({ path: p, digest: now });
    if (was !== null && now === null) deleted.push({ path: p, digest: was });
  }
  const runs = plan.steps.flatMap((s) => (s.kind === 'run' ? [s.command] : []));
  return { id: plan.digest, command: plan.command, phase: plan.phase, appliedAt, kitVersion: plan.kitVersion, edits, runs, created, deleted };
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
  return notes.run({ seen: new Set(), note: opts.note }, async () => {
    await assertMayRun(root, env); // rounds 11 and 12: before the lock, which is a write too
    // one apply or rollback per repo at a time (review I-4): taken before anything is read, held to the end
    return withApplyLock(await realpath(root), env, () => applyLocked(root, opts, env));
  });
}

async function applyLocked(root: string, opts: ApplyOptions, env: NodeJS.ProcessEnv): Promise<ApplyResult> {
  await assertStateFilesReal(root); // round 3, row 2 and round 4, row 1
  // round 11, row 3: a rollback stopped in its clean-up, past clearing the journal, is finished by --rollback before anything
  // else; no apply writes, or starts a transaction, over its record. Round 13, row 3: nor over any record of this repo's the
  // journal doesn't list (as pending, or as applied: a run killed in its clean-up), marked or not; the stale-plan refusal
  // never comes first, and its way out (a new plan, applied) would sweep the copies
  const stopped = await recordNow(root, env);
  if (stopped !== null) {
    const now = await loadJournal(root);
    if (now.pending === null && !now.entries.some((e) => e.id === stopped.id)) throw stopped.kept !== undefined || stopped.rollingBack === true ? rollbackUnfinished(stopped.id) : stoppedApply(stopped.id);
  }
  let plan: Plan;
  try {
    plan = await readPlan(root);
  } catch (e) {
    if (!(e instanceof PlanError && e.code === 'missing')) throw e;
    const pending = (await loadJournal(root)).pending;
    if (pending === null) return nothing();
    await recordOf(root, pending, env); // a transaction this machine never started is reported as such
    throw new PlanError('missing', 'plan.json is gone while an apply is pending; run izzy-ds apply --rollback');
  }

  // 1. authorship, the confirmed digest, the kit version, the journal, consent
  await assertPlanMadeHere(root, plan, env);
  assertConfirmedPlan(plan, opts.confirmedDigest);
  const version = kitVersion(opts.pkgRoot);
  if (plan.kitVersion !== version) {
    throw new PlanError('invalid', `plan.json was made by izzy-ds ${plan.kitVersion}, but this is izzy-ds ${version}; re-run the command with izzy-ds ${version}`);
  }
  // A plan with conflicts is never partly applied: what it would leave out can change what the rest means, and the
  // checks at write time can see what the plan check couldn't (a foreign dist/registry.json under a home config).
  if (plan.conflicts.length > 0) throw new PlanError('conflicts', `the plan lists ${plan.conflicts.length} conflict(s); resolve them and plan again`);
  let journal = await loadJournal(root);
  if (journal.entries.some((e) => e.id === plan.digest)) {
    // a run killed in its clean-up (round 2, M-1); its copies only when this user's record still claims them (round 14, row 4)
    if (journal.pending === null) await cleanUpApplied(root, plan.digest, env, (await recordNow(root, env))?.id === plan.digest);
    return { status: 'already-applied', applied: 0, conflicts: [], ran: [], next: [] };
  }
  let record: PendingRecord | null = null;
  if (journal.pending !== null) {
    record = await recordOf(root, journal.pending, env);
    if (journal.pending.id !== plan.digest) {
      throw new PlanError('pending', `an apply of another plan is pending (${journal.pending.id}); run izzy-ds apply --rollback, then plan again`);
    }
    // round 3, row 4: a rollback under way is finished, never resumed as an apply (a record marked rolled back, round 11,
    // row 3, always has its journal marked rolling back first, or no `pending` at all)
    if (journal.pending.rollingBack === true) {
      // after a stop: the team may have changed files since; it always finishes, keeping what it can't safely undo
      const outcome = await rollBack(root, record, journal, env, true);
      const what = outcome.restored.length === 0 ? 'nothing needed restoring' : `restored ${outcome.restored.join(', ')}`;
      const kept = outcome.kept.length === 0 ? '' : `. ${keptList(record.id, await presentKept(root, record, outcome.kept))}`;
      throw new ApplyError(
        `the last apply of this plan failed and its rollback was interrupted; izzy-ds finished the rollback (${what}). Nothing was applied: fix what made it fail, then apply again${kept}`,
        { stepIndex: null, restored: outcome.restored, ran: [] },
      );
    }
  }
  const consent = await applyConfirmation(root, plan, { isTTY: false, yes: opts.consented === true }, env);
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
  if (firstRun?.kind === 'run') await assertNoCommittedNodeModules(root, firstRun.command);
  if (record === null) await assertPlanAllowed(root, plan.command, plan.steps, journal, ctx.links);
  await assertStagingReal(root, plan.digest);

  // 3. base: what the plan was made against, and what each step finds and leaves. A resume needs every staged copy, the
  // manifest's too, before it writes anything (round 11, row 1): otherwise a failure after it could no longer be undone
  const expected = expectations(plan, record === null ? await baseOnDisk(root, plan) : await resumeCopies(root, record));
  if (record !== null) {
    await resumeManifest(root, record);
    await assertResumable(root, plan, expected);
  }

  // 4. the transaction
  const resuming = record !== null;
  if (record === null) {
    await startTransaction(root, plan, env);
    journal = await loadJournal(root);
    record = await recordOf(root, journal.pending!, env);
  }
  if (resuming) await removeDebris(root, record, false); // the temp files a killed run left
  const done = new Set(journal.pending!.done);
  const previouslyDone = done.size;
  const ran: string[][] = [];
  let index: number | null = null;
  const final = new Map<string, Bytes | null>();
  for (const e of expected) if (e) final.set(e.path, e.after);
  try {
    // 5. each step not yet done, recorded done after it
    for (const [i, step] of plan.steps.entries()) {
      index = i;
      if (done.has(i)) continue;
      if (step.kind === 'run') {
        ran.push(step.command);
        // what the command left the journaled files in is recorded once it exits, whatever its exit code (round 9, row 3):
        // the apply's own, so a rollback after a later stop reverts it. Known limit (round 9, row 4): a change the team
        // makes while the command runs can't be told from the command's, and counts as the apply's
        try {
          await runStep({ ...ctx, journal }, step); // re-run on resume: only idempotent installs are allowed
        } catch (e) {
          const failed = record;
          record = await recordRunResults(root, failed, env).catch(() => failed); // the step's own failure is what is reported
          throw e;
        }
        record = await recordRunResults(root, record, env);
        ctx.links = await readAgentLinks(root, { packageDir: plan.packageDir }); // a command may have made a link
      } else {
        const e = expected[i]!;
        const now = digestOf(await readOrNull(root, e.path));
        if (now !== digestOf(e.after)) {
          // a file step whose target already holds its result is done (a run killed before its journal save)
          if (now !== digestOf(e.before)) throw new Error(`${e.path} changed while izzy-ds was applying the plan`);
          record = await writeStep({ ...ctx, journal }, step, e.after, record, env);
        }
      }
      done.add(i);
      journal = { ...journal, pending: { ...journal.pending!, done: [...done].sort((a, b) => a - b) } };
      await writeJournal(root, journal, record.id);
    }
    // 7. the manifest, then the journal entry with pending cleared
    index = null;
    const manifest = manifestAfter(await loadManifest(root), plan, final, version);
    // the manifest a run step changed is saved with that change kept: recorded first, so a stop right after the save
    // reverts it rather than taking it for the team's (round 8, row 2). Begin recorded the one with no run step's change
    record = await recordResults(root, record, env, [[MANIFEST_PATH, sha256(manifestText(manifest))]]);
    await saveManifest(root, manifest, tempNameFor(record.id, 'file', MANIFEST_PATH));
    await ownLikeFolder(root, MANIFEST_PATH);
    const entry = await journalEntry(root, plan, expected, (opts.today ?? todayUTC)());
    // saved first, assigned after (round 4, row 5): if the save fails, the rollback works on the journal as it is on disk
    const next: Journal = { ...journal, entries: [...journal.entries, entry], pending: null };
    await writeJournal(root, next, record.id);
    journal = next;
  } catch (err) {
    const failed = index === null ? 'recording the applied plan' : `step ${index + 1}`;
    // the record as it is on disk (round 7, row 5): a step that failed part way may have saved folders it made
    const current = await ownRecord(root, env).catch(() => null);
    if (current !== null && current.id === record.id) record = current;
    let outcome: Restored;
    try {
      outcome = await rollBack(root, record, journal, env, false); // in-process: it saw every write; the staged manifest too (review M-1)
    } catch (again) {
      if (again instanceof ApplyError && again.message.startsWith('rolling back finished')) {
        throw new ApplyError(`${failed} failed: ${messageOf(err)}; ${again.message}`, { stepIndex: index, restored: again.restored, ran });
      }
      // round 12, row 2: no refusal inside a rollback names `izzy-ds apply --rollback` any more (round 11, row 6's guard
      // against naming it twice went with the copy refusals), so it is named once, here
      throw new ApplyError(`${failed} failed: ${messageOf(err)}; rolling back failed too: ${messageOf(again)}; run izzy-ds apply --rollback`, { stepIndex: index, restored: [], ran });
    }
    if (outcome.left.length > 0) throw new ApplyError(`${failed} failed: ${messageOf(err)}; the rollback is not finished: ${leftMessage(outcome)}`, { stepIndex: index, restored: outcome.restored, ran });
    const what = outcome.restored.length === 0 ? 'nothing needed restoring' : `restored ${outcome.restored.join(', ')}`;
    throw new ApplyError(`${failed} failed: ${messageOf(err)}; the plan was rolled back (${what})`, { stepIndex: index, restored: outcome.restored, ran });
  }

  await cleanUpApplied(root, plan.digest, env, true);
  return { status: 'applied', applied: plan.steps.length - previouslyDone, conflicts: plan.conflicts, ran, next: plan.next };
}
