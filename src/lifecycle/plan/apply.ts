// The apply engine (spec §9.3, §9.5): the one place a plan changes a user's repo. A plan is applied only when this
// machine's user made it, it is the plan the developer confirmed, the consent it needs is re-derived from the disk,
// it was made by this izzy-ds version, and every file it touches still holds what it held at plan time. The steps run
// as one staged, journaled transaction: every touched file is copied to `.izzy-ds/staging/<hex>/` first, each step is
// recorded done in the journal's `pending`, a failure restores the copies, and a run killed half-way is resumed (or
// rolled back) by the next `izzy-ds apply` (or `--rollback`).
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
import { Buffer } from 'node:buffer';
import type { Stats } from 'node:fs';
import { lstat, readdir, realpath, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { adapters } from '../../adapters/index.js';
import { loadCompat, type Compat } from '../../core/compat.js';
import { CONFIG_PATH, ConfigError, parseConfig } from '../../core/config.js';
import { isRepoPath, mkdirSafe, readBytesSafe, readTextSafe, removeFileSafe, resolveInside, sha256, toRepoPath, writeFileSafe } from '../../core/safe-fs.js';
import { findPoisonedKey, prettyJson } from '../json.js';
import { kitVersion } from '../package.js';
import { checkUserStateFile, ensureUserStateDir, pendingRecordPath, withApplyLock, withUserStateLock, writeUserStateFile } from '../user-dir.js';
import { blockDigest, findBlock, upsertBlock } from './blocks.js';
import { applyConfirmation, assertConfirmedPlan, assertPlanMadeHere } from './consent.js';
import { loadJournal, saveJournal, type Journal, type JournalEdit, type JournalEntry, type PendingTransaction } from './journal.js';
import { MANIFEST_PATH, blockKey, loadManifest, saveManifest, type KitManifest } from './manifest.js';
import { assertPlanAllowed, kitPathTrusted, readAgentLinks, type AgentLinks } from './ownership.js';
import { DIGEST_PATTERN, JOURNAL_PATH, STAGING_ROOT, backupPath, fileInTheWay, fold, isStatePath, stagingDir } from './paths.js';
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
  // round 7, row 1: for each path absent when it began, the digest of every file a step of the plan leaves there; a
  // rollback deletes a file there only when it still holds one of them (the content guard)
  written: z.record(z.string(), z.array(digestSchema)).optional(),
  kit: z.array(z.string()).optional(), // the plan's kit-owned creates: restored only while kitPathTrusted holds
  journal: digestSchema.nullable().optional(), // the journal's digest when it began; null: there was none (round 2, M-1)
});
type PendingRecord = z.infer<typeof transactionSchema>;
const recordsSchema = z.strictObject({ version: z.literal(1), transactions: z.record(z.string(), transactionSchema) });

// Every repo's pending transaction on this machine, keyed by the repo's real path. The file must pass
// checkUserStateFile; one that isn't a record izzy-ds wrote vouches for nothing and is PlanError('user-dir').
async function readRecords(dir: string, env: NodeJS.ProcessEnv): Promise<Map<string, PendingRecord>> {
  const file = pendingRecordPath(env);
  if ((await checkUserStateFile(file)) === 'absent') return new Map();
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

const notStartedHere = (id: string) =>
  new PlanError(
    'pending',
    `${JOURNAL_PATH} records an apply in progress (${id}) that wasn't started on this machine; izzy-ds resumes or rolls back only ` +
      `its own transactions, so nothing was changed. Finish or undo it where it started, or check the files its "pending" ` +
      `lists and remove "pending" from ${JOURNAL_PATH} by hand`,
  );

// The per-user record of the journal's pending transaction, or PlanError('pending') when this machine never started it.
async function recordOf(root: string, pending: PendingTransaction, env: NodeJS.ProcessEnv): Promise<PendingRecord> {
  const dir = await ensureUserStateDir(env);
  const record = (await readRecords(dir, env)).get(await realpath(root));
  if (record === undefined || record.id !== pending.id) throw notStartedHere(pending.id);
  if (prettyJson(record.backups) !== prettyJson(pending.backups)) {
    throw new PlanError('tampered', `${JOURNAL_PATH}: the pending transaction's backups aren't the ones izzy-ds recorded when it began; restore them by hand`);
  }
  return record;
}

// Two identities name the same folder: the same device and inode and link-ness, and, when both sides know it, the same
// birth time (round 7, row 1: Linux gives a folder made right after another is removed the removed one's inode).
const known = (birth: string | undefined): birth is string => birth !== undefined && birth !== '0';
const sameId = (was: SegmentId, now: SegmentId): boolean =>
  was.dev === now.dev && was.ino === now.ino && was.link === now.link && (!known(was.birth) || !known(now.birth) || was.birth === now.birth);
// Two repo paths a case-folding or normalising disk opens as one: the same number of segments, each pair equal after
// `fold` (NFC, ignorables dropped, full case fold) (round 7, row 2).
const foldsTo = (a: string, b: string): boolean => a.split('/').length === b.split('/').length && fold(a) === fold(b);

// How a folder on disk (`now`, its lstat identity) stands against the per-user record (rounds 6 and 7):
// - 'same': it is the folder recorded for `rel`, or, on a disk that opens one folder under several spellings (APFS and
//   NTFS fold case, HFS+ normalises), the folder recorded under another spelling of the same path (`foldsTo`) with the
//   same identity, never a link (round 7, row 2: identity alone doesn't make two paths one).
// - 'other': `rel`'s record names another folder (a swap, or a link put in its place).
// - 'unplaced': `rel`'s record is of a folder the apply made but hadn't renamed into its name yet, and the folder there
//   isn't proven to be that one by its birth time (round 7, row 1(c): a team folder can get its inode).
// - 'unrecorded': nothing is recorded for it.
function recordedMatch(record: PendingRecord, rel: string, now: SegmentId): 'same' | 'other' | 'unplaced' | 'unrecorded' {
  const segments = record.segments ?? {};
  if (Object.hasOwn(segments, rel)) {
    const was = segments[rel]!;
    if (was.placed === false) return sameId(was, now) && known(was.birth) && known(now.birth) ? 'same' : 'unplaced';
    return sameId(was, now) ? 'same' : 'other';
  }
  if (!now.link) {
    for (const [other, was] of Object.entries(segments)) {
      if (other !== rel && foldsTo(other, rel) && !was.link && was.placed !== false && sameId(was, now)) return 'same';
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

/**
 * The temp name the apply gives what it makes in a folder (round 7, row 4): `.izzy-tmp-` and 16 hex of
 * sha256(<transaction> NUL <kind> NUL <path>), the same for a path in every run of the transaction, so the debris sweep
 * removes exactly these names, recomputed from the record, never a pattern (a team's `.izzy-tmp-*` entry stays).
 */
export function tempNameFor(id: string, kind: 'file' | 'dir', rel: string): string {
  return `.izzy-tmp-${sha256(`${id}\0${kind}\0${rel}`).slice('sha256:'.length, 'sha256:'.length + 16)}`;
}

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
// temp name, the record saves its identity as not yet placed, and only then is it renamed into place; once every level
// is in place, one more record write marks them placed (round 7, row 1(c)).
// - A recorded folder (a begin-time segment, or one the apply made) that is now another folder, or a link put in its
//   place, refuses the step: `its folder <rel> isn't the one …; izzy-ds writes nothing into it` (`deletes nothing in it`
//   for a delete). One the apply made but hadn't placed, not proven by its birth time, refuses as one izzy-ds never placed.
// - A folder that was there when the apply began and is gone now refuses the step: it is never made again (round 7, row 7).
// - A folder the plan needed that has no record ('unrecorded') isn't the apply's: none of its own stands at its name
//   unrecorded. Nothing is written into it, empty or not, or through it when it is a link.
// - `p`'s own folder, when it was there when the apply began, must still be the one recorded then (`real`).
async function checkFolders(root: string, record: PendingRecord, env: NodeJS.ProcessEnv, p: string, make: boolean): Promise<PendingRecord> {
  const realRoot = await resolveInside(root, '.');
  const segments = p.split('/').slice(0, -1);
  const nothing = make ? 'izzy-ds writes nothing into it' : 'izzy-ds deletes nothing in it';
  const placedNow: string[] = [];
  for (let i = 1; i <= segments.length; i++) {
    const rel = segments.slice(0, i).join('/');
    const abs = path.join(realRoot, ...segments.slice(0, i));
    const st = await lstat(abs, { bigint: true }).catch((e: unknown) => {
      if (isMissing(e)) return null;
      throw e;
    });
    if (st === null) {
      if (!madeByPlan(record, rel)) throw new Error(`its folder ${rel} isn't the one that was there when the apply began (it's gone); ${nothing}`);
      if (!make) return record; // nothing below it to delete
      await mkdirSafe(root, rel, {
        temp: tempNameFor(record.id, 'dir', rel),
        placing: async (made) => {
          record = await recordFolders(root, record, env, { [rel]: { dev: String(made.dev), ino: String(made.ino), link: false, birth: String(made.birth), placed: false } });
        },
      });
      placedNow.push(rel);
      continue;
    }
    const match = recordedMatch(record, rel, idOf(st));
    if (match === 'same') continue;
    if (match === 'other') throw new Error(`${notTheOne(record, rel)}; ${nothing}`);
    if (match === 'unplaced') throw new Error(`${notPlaced(rel)}; ${nothing}`);
    if (!madeByPlan(record, rel)) continue; // no record of it: a folder that was there when the apply began
    if (st.isSymbolicLink()) throw new Error(`${rel} ${UNRECORDED}; it is a link, so ${make ? 'izzy-ds writes nothing through it' : 'izzy-ds deletes nothing through it'}`);
    if (!st.isDirectory() || (await readdir(abs)).length > 0) throw new Error(`${rel} ${UNRECORDED}; it holds files izzy-ds never wrote, so ${nothing}`);
    throw new Error(`${rel} ${UNRECORDED}, so ${nothing}`);
  }
  if (placedNow.length > 0) {
    const segs = record.segments ?? {};
    record = await recordFolders(root, record, env, Object.fromEntries(placedNow.map((rel) => [rel, { ...segs[rel]!, placed: true }])));
  }
  const began = record.real !== undefined && Object.hasOwn(record.real, p) ? record.real[p] : undefined;
  if (began !== undefined && began.dev !== null) {
    const place = await placeOf(root, p);
    const birthDiffers = known(began.birth) && known(place.birth) && began.birth !== place.birth;
    if (place.dir !== began.dir || place.dev !== began.dev || place.ino !== began.ino || birthDiffers) {
      throw new Error(`its folder ${segments.length === 0 ? '.' : segments.join('/')} isn't the one that was there when the apply began; ${nothing}`);
    }
  }
  return record;
}

// After a rollback's restores and debris sweep, each folder the plan needed that is still there and isn't provably the
// apply's own: left, so it can be put back (round 6, row 3). A recorded folder that is now another one, one izzy-ds made
// but never placed, and one with no record (the debris sweep removes none of them); a folder that is the apply's own and
// holds the team's files stays, silently.
async function foldersLeft(root: string, record: PendingRecord): Promise<string[]> {
  const realRoot = await resolveInside(root, '.');
  const left: string[] = [];
  for (const rel of record.folders ?? []) {
    const abs = path.join(realRoot, ...rel.split('/'));
    const st = await lstat(abs, { bigint: true }).catch(() => null);
    if (st === null) continue;
    const match = recordedMatch(record, rel, idOf(st));
    if (match === 'same') continue;
    if (match === 'other') left.push(`${rel}: it isn't the folder the apply created, so izzy-ds left it as it is`);
    else if (match === 'unplaced') left.push(`${rel}: izzy-ds never placed it there, so izzy-ds left it as it is`);
    else if (st.isSymbolicLink()) left.push(`${rel}: it ${UNRECORDED}; it is a link, so izzy-ds deleted nothing through it`);
    else if (!st.isDirectory() || (await readdir(abs)).length > 0) left.push(`${rel}: it ${UNRECORDED}; it holds files izzy-ds never wrote, so izzy-ds deleted nothing in it`);
    else left.push(`${rel}: it ${UNRECORDED}, so izzy-ds left it as it is`);
  }
  return left;
}

// This repo's per-user transaction record, whatever the journal says, or null.
async function ownRecord(root: string, env: NodeJS.ProcessEnv): Promise<PendingRecord | null> {
  const dir = await ensureUserStateDir(env);
  return (await readRecords(dir, env)).get(await realpath(root)) ?? null;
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
    if (!st.isDirectory()) throw fileInTheWay(rel);
  }
}

// Deletes `.izzy-ds/staging/<hex>` (the WRITE_ALLOWLIST waiver): only after assertStagingReal, at the path resolveInside
// gives, so it is the real folder under the repo's own `.izzy-ds`.
async function removeStagingDir(root: string, id: string): Promise<void> {
  await assertStagingReal(root, id);
  await rm(await resolveInside(root, stagingDir(id)), { recursive: true, force: true });
}

// The copy of `p` in staging, written only where no link redirects it (the folders under `<hex>` are izzy-ds's own).
async function writeCopy(root: string, id: string, p: string, data: Bytes): Promise<string> {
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
  await writeFileSafe(root, copy, data);
  return copy;
}

// The staged copies of a pending transaction, each checked against the digest recorded per user: a copy edited in the
// repo since (or gone) restores nothing, and nothing is changed (PlanError('tampered')).
async function stagedCopies(root: string, record: PendingRecord): Promise<Map<string, Bytes | null>> {
  await assertStagingReal(root, record.id);
  const copies = new Map<string, Bytes | null>();
  for (const [p, copy] of Object.entries(record.backups)) {
    const expected = Object.hasOwn(record.base, p) ? record.base[p] : undefined;
    const tampered = () => new PlanError('tampered', `${copy ?? p} doesn't hold the copy izzy-ds made of ${p} before applying; restore ${p} by hand`);
    if (copy === null) {
      if (expected !== null) throw tampered();
      copies.set(p, null);
      continue;
    }
    await assertRegularStateFile(root, copy); // a copy that is a link is never read through (round 4, row 1)
    let data: Bytes;
    try {
      data = await readBytesSafe(root, copy);
    } catch (e) {
      if (isMissing(e)) throw tampered();
      throw e;
    }
    if (sha256(data) !== expected) throw tampered();
    copies.set(p, data);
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
    if (st === null || recordedMatch(record, dir, idOf(st)) !== 'same') continue;
    // rmdir removes only an empty folder (the WRITE_ALLOWLIST waiver): one something else was written to stays
    await rmdir(path.join(realRoot, dir)).catch(() => undefined);
  }
}

// Where beginTransaction keeps the manifest's copy: a state path, so it can never be a backup key (review M-1).
const manifestCopy = (id: string) => backupPath(id, MANIFEST_PATH);

// The manifest's staged copy, checked against the digest recorded per user (PlanError('tampered') otherwise); null when
// there was no manifest; undefined for a record from before the manifest was staged.
async function stagedManifest(root: string, record: PendingRecord): Promise<Bytes | null | undefined> {
  if (record.manifest === undefined || record.manifest === null) return record.manifest;
  await assertRegularStateFile(root, manifestCopy(record.id));
  const data = await readOrNull(root, manifestCopy(record.id));
  if (data === null || sha256(data) !== record.manifest) {
    throw new PlanError('tampered', `${manifestCopy(record.id)} doesn't hold the copy izzy-ds made of ${MANIFEST_PATH} before applying; restore it by hand`);
  }
  return data;
}

interface Restored {
  restored: string[];
  left: string[]; // `<path>: <why>`, naming the link when one is in the way
}

// Puts every touched path back as its copy holds it (a null copy: the path didn't exist, so it is removed), then the
// manifest. Every copy is checked before anything is written. Only paths that differ are written, each on its own: one
// that can't be restored (its folder now leads out of the repo, or into `.git`, `node_modules` or izzy-ds's state) is
// listed in `left` and the rest go on (review I-3). Every path the record has is accounted for, a created file whose
// folder now leads out of the repo included: it is left with the reason, never skipped (round 3, row 6).
async function restore(root: string, record: PendingRecord, copies: ReadonlyMap<string, Bytes | null>, manifest: Bytes | null | undefined): Promise<Restored> {
  const restored: string[] = [];
  const left: string[] = [];
  const put = async (p: string, data: Bytes | null) => {
    try {
      // where the path leads now, before anything is read or written through it (round 2, I-1): a folder that resolves
      // elsewhere than when the apply began (a link a run step swapped in) gets nothing, a created file included. Compared
      // exactly, never folded, and by device and inode too (round 3, row 1)
      const place = await placeOf(root, p);
      const real = place.dir === '.' ? p.slice(p.lastIndexOf('/') + 1) : `${place.dir}/${p.slice(p.lastIndexOf('/') + 1)}`;
      const recorded = record.real !== undefined && Object.hasOwn(record.real, p) ? record.real[p] : undefined;
      // a folder the apply created is compared by its identity below, not by its spelling (round 6, row 2)
      const moved = recorded !== undefined && recorded.dev !== null && (place.dir !== recorded.dir || place.dev !== recorded.dev || place.ino !== recorded.ino);
      if (moved) throw new PlanError('invalid', `it now resolves to ${real}, not to the folder it was in when the apply began`);
      if (recorded !== undefined && recorded.dev === null) {
        // the folder didn't exist when the apply began (round 4, row 3): every segment must still be the one recorded, by
        // its identity whatever its spelling (round 6, row 2), and a folder the apply created is never a link (an
        // NFD-named sibling's link keeps the NFC-normalised path). Nothing is deleted into a folder the apply has no record
        // of making: foldersLeft lists it
        for (const [rel, now] of await segmentIds(root, p)) {
          const match = recordedMatch(record, rel, now);
          if (match === 'same') continue;
          if (match === 'other') throw new PlanError('invalid', notTheOne(record, rel));
          if (match === 'unplaced') throw new PlanError('invalid', notPlaced(rel));
          if (madeByPlan(record, rel)) return;
          if (now.link) throw new PlanError('invalid', `its folder ${rel} isn't the one that was there when the apply began`);
        }
      }
      if (record.kit?.includes(p) && !(await kitPathTrusted(root, p))) throw new PlanError('invalid', 'a symlinked folder leads this kit file elsewhere');
      // the manifest is izzy-ds's own state file, under a `.izzy-ds` assertStagingReal found no link at
      if (p !== MANIFEST_PATH && isStatePath(real)) throw new PlanError('invalid', `it now resolves to ${real}, where izzy-ds restores nothing`);
      const current = await readOrNull(root, p);
      if (digestOf(current) === digestOf(data)) return;
      // the content guard (round 7, row 1(b), on any file system): a file at a path that was absent when the apply began
      // is deleted only when it holds what a step of the plan wrote there; anything else is someone else's
      if (data === null && current !== null && record.written !== undefined && Object.hasOwn(record.written, p) && !record.written[p]!.includes(digestOf(current)!)) {
        throw new PlanError('invalid', "it isn't the file the apply wrote");
      }
      if (data === null) await removeFileSafe(root, p);
      else await writeFileSafe(root, p, data, { temp: tempNameFor(record.id, 'file', p) });
      restored.push(p);
    } catch (e) {
      // every path the record has is accounted for: one that can't be put back is left, with the reason, and pending is
      // kept (round 3, row 6), a created file whose folder now leads out of the repo included
      left.push(`${p}: ${messageOf(e)}${await linkNote(root, p).catch(() => '')}`);
    }
  };
  for (const [p, data] of copies) await put(p, data);
  if (manifest !== undefined) await put(MANIFEST_PATH, manifest);
  return { restored, left };
}

// Restores the copies and removes the debris; then, when nothing was left, clears `pending` and the per-user record and
// deletes staging. A path left keeps all three, so `izzy-ds apply --rollback` can finish once it is fixed.
async function rollBack(root: string, record: PendingRecord, journal: Journal, env: NodeJS.ProcessEnv): Promise<Restored> {
  // durably marked first (round 3, row 4): a run killed during the restores leaves a journal a later apply or --rollback
  // finishes rolling back, never one it resumes as if the restored steps were still done
  // every copy is checked first: a copy that isn't what izzy-ds staged changes nothing, the mark included
  const copies = await stagedCopies(root, record);
  const manifest = await stagedManifest(root, record);
  if (journal.pending !== null && journal.pending.rollingBack !== true) {
    journal = { ...journal, pending: { ...journal.pending, rollingBack: true } };
    await saveJournal(root, journal);
  }
  const outcome = await restore(root, record, copies, manifest);
  await removeDebris(root, record, true);
  outcome.left.push(...(await foldersLeft(root, record)));
  if (outcome.left.length > 0) return outcome;
  // a journal this transaction created goes with it (round 2, M-1); one that was there keeps its entries. If that save
  // fails, `pending` stays on disk marked rolling back, and --rollback finishes it (round 4, row 5)
  try {
    if (record.journal === null && journal.entries.length === 0) await removeFileSafe(root, JOURNAL_PATH);
    else await saveJournal(root, { ...journal, pending: null });
  } catch (e) {
    throw new ApplyError(`rolling back finished, but the journal couldn't be saved (${messageOf(e)}); run izzy-ds apply --rollback`, { stepIndex: null, restored: outcome.restored, ran: [] });
  }
  await updateRecords(root, env, (all, realRoot) => {
    if (all.get(realRoot)?.id === record.id) all.delete(realRoot);
  });
  await sweepState(root, null);
  return outcome;
}

// writeFileSafe's random temp names, swept by pattern only in `.izzy-ds`, izzy-ds's own folder (the journal's, the
// manifest's and plan.json's writes); in the plan's folders the apply derives its temp names (tempNameFor).
const STATE_TEMP = /^\.izzy-tmp-[0-9a-f]{16}$/;

// `.izzy-ds`'s own debris (round 2, M-1): writeFileSafe's temp files in it, every staging folder except `keep`'s (the
// pending transaction's, which no journal entry but `pending` references), and `.izzy-ds/staging` once it is empty.
// Each staging folder goes through removeStagingDir (no symlink on its path); a name that isn't a plan digest stays.
async function sweepState(root: string, keep: string | null): Promise<void> {
  const realRoot = await resolveInside(root, '.');
  if (!(await realFolder(realRoot, '.izzy-ds'))) return;
  for (const name of await readdir(path.join(realRoot, '.izzy-ds')).catch(() => [] as string[])) {
    if (STATE_TEMP.test(name) && (await lstat(path.join(realRoot, '.izzy-ds', name)).catch(() => null))?.isFile()) await removeFileSafe(root, `.izzy-ds/${name}`);
  }
  if (!(await realFolder(realRoot, STAGING_ROOT))) return;
  for (const name of await readdir(path.join(realRoot, STAGING_ROOT)).catch(() => [] as string[])) {
    const id = `sha256:${name}`;
    if (DIGEST_PATTERN.test(id) && id !== keep) await removeStagingDir(root, id);
  }
  // rmdir removes only an empty folder (the WRITE_ALLOWLIST waiver)
  await rmdir(path.join(realRoot, STAGING_ROOT)).catch(() => undefined);
}

// The success clean-up, also run for a plan the journal already lists (a run killed before it finished, round 2, M-1):
// the per-user record, the staging copies, then plan.diff and plan.json last, so a kill before the end leaves the plan
// for the next run to finish the clean-up with.
async function cleanUpApplied(root: string, digest: string, env: NodeJS.ProcessEnv): Promise<void> {
  await updateRecords(root, env, (all, realRoot) => {
    if (all.get(realRoot)?.id === digest) all.delete(realRoot);
  });
  await sweepState(root, null);
  await removeFileSafe(root, PLAN_DIFF_PATH);
  await removeFileSafe(root, PLAN_PATH);
}

const leftMessage = (outcome: Restored) =>
  `${outcome.restored.length === 0 ? 'it restored nothing' : `it restored ${outcome.restored.join(', ')}`} but couldn't restore ${outcome.left.join('; ')}; ` +
  'fix that, then run izzy-ds apply --rollback';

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
async function assertResumable(root: string, plan: Plan, expected: readonly (Expected | null)[]): Promise<void> {
  for (const [p, want] of Object.entries(plan.base)) {
    const now = digestOf(await readOrNull(root, p));
    if (now === want || expected.some((e) => e?.path === p && digestOf(e.after) === now)) continue;
    throw new PlanError('stale', `${p} changed while the apply was interrupted; run izzy-ds apply --rollback, then plan again`);
  }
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
  await sweepState(root, null); // copies and temp files an earlier run left, this plan's included (round 2, M-1)
  const journalBefore = digestOf(await readOrNull(root, JOURNAL_PATH));
  const real: [string, { dir: string; dev: string | null; ino: string | null; birth: string }][] = [];
  const segments = new Map<string, SegmentId>();
  for (const p of Object.keys(plan.base)) {
    const place = await placeOf(root, p);
    real.push([p, place]);
    if (place.dev === null) for (const [rel, id] of await segmentIds(root, p)) segments.set(rel, id);
  }
  const backups: [string, string | null][] = [];
  const base: [string, string | null][] = [];
  const initial = new Map<string, Bytes | null>();
  for (const [p, want] of Object.entries(plan.base)) {
    const data = await readOrNull(root, p);
    if (digestOf(data) !== want) throw stale(p, 'changed after the plan was made');
    backups.push([p, data === null ? null : await writeCopy(root, plan.digest, p, data)]);
    base.push([p, want]);
    initial.set(p, data);
  }
  // round 7, row 1(b): what the plan's steps leave at each path that is absent now, for the rollback's content guard
  const written = new Map<string, Set<string>>();
  for (const e of expectations(plan, initial)) {
    if (e === null || e.after === null || plan.base[e.path] !== null) continue;
    written.set(e.path, (written.get(e.path) ?? new Set()).add(sha256(e.after)));
  }
  const manifest = await readOrNull(root, MANIFEST_PATH);
  if (manifest !== null) await writeCopy(root, plan.digest, MANIFEST_PATH, manifest);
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
    written: Object.fromEntries([...written].map(([p, digests]) => [p, [...digests].sort()])),
  };
  // the per-user record first: a journal `pending` without one could never be finished or rolled back
  await updateRecords(root, env, (all, realRoot) => void all.set(realRoot, record));
  await saveJournal(root, { ...journal, pending: { id: plan.digest, startedAt, done: [], backups: record.backups } });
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
export async function rollbackPending(root: string, env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  return withApplyLock(await realpath(root), env, () => rollbackLocked(root, env));
}

async function rollbackLocked(root: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  await assertStateFilesReal(root); // round 3, row 2 and round 4, row 1: never read state, or drop the record, through a link
  const journal = await loadJournal(root);
  if (journal.pending === null) {
    // No journal `pending`. A per-user record of this repo's is either an applied plan's (the journal lists it), or a
    // transaction whose `pending` never reached the journal or was lost since: the record is written only once every
    // copy is staged, so it is rolled back from the record, which is trusted, unlike repo content. A record is dropped
    // only once its staging folder is gone (round 3, row 2). Then debris is swept (round 2, M-1).
    const record = await ownRecord(root, env);
    if (record !== null && !journal.entries.some((e) => e.id === record.id) && (await stagingExists(root, record.id))) {
      const outcome = await rollBack(root, record, journal, env);
      if (outcome.left.length > 0) throw new ApplyError(`the rollback is not finished: ${leftMessage(outcome)}`, { stepIndex: null, restored: outcome.restored, ran: [] });
      return outcome.restored;
    }
    await sweepState(root, null);
    // always through the record lock, so a dead run's lock and its leftovers there are swept too (round 2, M-1)
    await updateRecords(root, env, (all, realRoot) => {
      if (record !== null) all.delete(realRoot);
    });
    return [];
  }
  const outcome = await rollBack(root, await recordOf(root, journal.pending, env), journal, env);
  if (outcome.left.length > 0) throw new ApplyError(`the rollback is not finished: ${leftMessage(outcome)}`, { stepIndex: null, restored: outcome.restored, ran: [] });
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
  // one apply or rollback per repo at a time (review I-4): taken before anything is read, held to the end
  return withApplyLock(await realpath(root), env, () => applyLocked(root, opts, env));
}

async function applyLocked(root: string, opts: ApplyOptions, env: NodeJS.ProcessEnv): Promise<ApplyResult> {
  await assertStateFilesReal(root); // round 3, row 2 and round 4, row 1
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
    if (journal.pending === null) await cleanUpApplied(root, plan.digest, env); // a run killed in its clean-up (round 2, M-1)
    return { status: 'already-applied', applied: 0, conflicts: [], ran: [], next: [] };
  }
  let record: PendingRecord | null = null;
  if (journal.pending !== null) {
    record = await recordOf(root, journal.pending, env);
    if (journal.pending.id !== plan.digest) {
      throw new PlanError('pending', `an apply of another plan is pending (${journal.pending.id}); run izzy-ds apply --rollback, then plan again`);
    }
    // round 3, row 4: a rollback under way is finished, never resumed as an apply
    if (journal.pending.rollingBack === true) {
      const outcome = await rollBack(root, record, journal, env);
      if (outcome.left.length > 0) throw new ApplyError(`the rollback is not finished: ${leftMessage(outcome)}`, { stepIndex: null, restored: outcome.restored, ran: [] });
      const what = outcome.restored.length === 0 ? 'nothing needed restoring' : `restored ${outcome.restored.join(', ')}`;
      throw new ApplyError(
        `the last apply of this plan failed and its rollback was interrupted; izzy-ds finished the rollback (${what}). Nothing was applied: fix what made it fail, then apply again`,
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

  // 3. base: what the plan was made against, and what each step finds and leaves
  const expected = expectations(plan, record === null ? await baseOnDisk(root, plan) : await stagedCopies(root, record));
  if (record !== null) await assertResumable(root, plan, expected);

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
        await runStep({ ...ctx, journal }, step); // re-run on resume: only idempotent installs are allowed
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
      await saveJournal(root, journal);
    }
    // 7. the manifest, then the journal entry with pending cleared
    index = null;
    await saveManifest(root, manifestAfter(await loadManifest(root), plan, final, version));
    const entry = await journalEntry(root, plan, expected, (opts.today ?? todayUTC)());
    // saved first, assigned after (round 4, row 5): if the save fails, the rollback works on the journal as it is on disk
    const next: Journal = { ...journal, entries: [...journal.entries, entry], pending: null };
    await saveJournal(root, next);
    journal = next;
  } catch (err) {
    const failed = index === null ? 'recording the applied plan' : `step ${index + 1}`;
    // the record as it is on disk (round 7, row 5): a step that failed part way may have saved folders it made
    const current = await ownRecord(root, env).catch(() => null);
    if (current !== null && current.id === record.id) record = current;
    let outcome: Restored;
    try {
      outcome = await rollBack(root, record, journal, env); // the staged manifest too (review M-1)
    } catch (again) {
      if (again instanceof ApplyError && again.message.startsWith('rolling back finished')) {
        throw new ApplyError(`${failed} failed: ${messageOf(err)}; ${again.message}`, { stepIndex: index, restored: again.restored, ran });
      }
      throw new ApplyError(`${failed} failed: ${messageOf(err)}; rolling back failed too: ${messageOf(again)}; run izzy-ds apply --rollback`, { stepIndex: index, restored: [], ran });
    }
    if (outcome.left.length > 0) throw new ApplyError(`${failed} failed: ${messageOf(err)}; the rollback is not finished: ${leftMessage(outcome)}`, { stepIndex: index, restored: outcome.restored, ran });
    const what = outcome.restored.length === 0 ? 'nothing needed restoring' : `restored ${outcome.restored.join(', ')}`;
    throw new ApplyError(`${failed} failed: ${messageOf(err)}; the plan was rolled back (${what})`, { stepIndex: index, restored: outcome.restored, ran });
  }

  await cleanUpApplied(root, plan.digest, env);
  return { status: 'applied', applied: plan.steps.length - previouslyDone, conflicts: plan.conflicts, ran, next: plan.next };
}
