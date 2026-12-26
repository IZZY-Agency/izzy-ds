// .izzy-ds/journal.json: every applied plan's integration edits with their exact before and after, the commands it
// ran and the files it created or deleted, so `remove` can undo them (spec §9.3); plus the pending transaction an
// interrupted apply resumes or rolls back (Task 3).
import path from 'node:path';
import { z } from 'zod';
import { isRepoPath, readBytesSafe, sha256, writeFileSafe } from '../../core/safe-fs.js';
import { jsonValueProblem, prettyJson } from '../json.js';
import { DIGEST_PATTERN, JOURNAL_PATH, backupPath, assertStateDirNotFile, directoryInTheWay, fileInTheWay, isDirectoryRead, isProjectEditPath, isStatePath } from './paths.js';
import { reversalSchema } from './plan-file.js';
import { PlanError, type LifecycleCommand, type Reversal } from './types.js';
import { codeOf } from '../errno.js';

export { JOURNAL_PATH, backupPath, stagingDir } from './paths.js';

export interface JournalEdit {
  path: string;
  before: string;
  after: string;
  description: string;
  reverse?: Reversal;
}
export interface JournalEntry {
  id: string; // the plan digest
  command: LifecycleCommand;
  phase: string;
  appliedAt: string;
  kitVersion: string;
  edits: JournalEdit[];
  runs: string[][];
  created: { path: string; digest: string }[];
  deleted: { path: string; digest: string }[];
  // what each path the plan based (plan.base) held once the apply finished: its sha256, or null when absent. The plan
  // counts as applied only while its paths still hold these (PR #21 review: a reverted plan is never taken for applied).
  left: Record<string, string | null>;
}
// A transaction found only in repo content is never trusted to roll back: apply also keeps a per-user record keyed by
// the repo's real path (pendingRecordPath, src/lifecycle/user-dir.ts) and only reports a journal `pending` without one.
export interface PendingTransaction {
  id: string; // the plan digest
  startedAt: string;
  done: number[];
  backups: Record<string, string | null>; // touched path -> backupPath(id, path), or null when it was absent
  rollingBack?: true; // the transaction is being rolled back (Task 3, round 3, row 4): a later apply finishes the rollback
  // Task 3, round 13, row 1(a): who began it (POSIX): its uid, and the absolute path of the per-user folder that holds its
  // record (`stateDir`: its parent's real path, then its own name). Only that uid, with that folder, finishes it; any other
  // run is refused before it writes, and told the one way out that reaches that record (apply.ts, notYours). The staging
  // folder's owner.json holds the same.
  uid?: number;
  stateDir?: string;
  // round 14, row 3: its user name (absent when the uid has no passwd entry) and its gid, for the way out's setpriv form
  // (`--reuid=<uid> --regid=<gid>`); round 15, row 6: the name a way out gives is the one this machine has for the uid, never
  // this recorded one, which is kept only for a person reading the journal
  user?: string;
  gid?: number;
  // round 15, row 3: the per-user folder's identity when the transaction began (`<dev>:<ino>`, and round 16, row 4,
  // `:<birth time>` where the file system keeps one): the folder at `stateDir` is the one holding its record only while it
  // is still a folder with that identity (apply.ts, ownerOf)
  stateId?: string;
  // round 15, row 4: written for its steps by hand, which round 16 removed (--adopt reads staging's copy of the steps); still
  // read from a journal round 15 wrote, and ignored
  folders?: string[];
  manifest?: boolean;
}
export interface Journal {
  version: 1;
  entries: JournalEntry[];
  pending: PendingTransaction | null;
}

// every journal path names a file the kit edited (or its staged copy): a project-edit path
const repoPath = z.string().refine(isProjectEditPath, { message: 'must be a repo-relative path izzy-ds may edit (no aliasing name)' });
const digest = z.string().regex(DIGEST_PATTERN, { message: 'must be sha256:<64 lowercase hex characters>' });
const fileRecord = z.strictObject({ path: repoPath, digest });
// a path a plan based (plan.base's keys, kit files included): any repo-relative POSIX path, as plan-file.ts takes
const basePath = z.string().refine(isRepoPath, { message: 'must be a repo-relative POSIX path' });

const schema = z.strictObject({
  version: z.literal(1),
  entries: z.array(
    z.strictObject({
      id: digest,
      command: z.enum(['init', 'adopt', 'sync', 'update', 'migrate', 'remove']),
      phase: z.string(),
      appliedAt: z.string(),
      kitVersion: z.string(),
      edits: z.array(z.strictObject({ path: repoPath, before: z.string(), after: z.string(), description: z.string(), reverse: reversalSchema.optional() })),
      runs: z.array(z.array(z.string())),
      created: z.array(fileRecord),
      deleted: z.array(fileRecord),
      left: z.record(basePath, digest.nullable()),
    }),
  ),
  pending: z
    .strictObject({
      id: digest,
      startedAt: z.string(),
      done: z.array(z.number().int().nonnegative()),
      backups: z.record(repoPath, repoPath.nullable()),
      rollingBack: z.literal(true).optional(),
      uid: z.number().int().nonnegative().optional(),
      stateDir: z.string().refine((d) => path.posix.isAbsolute(d), { message: 'must be an absolute path' }).optional(),
      user: z.string().min(1).optional(),
      gid: z.number().int().nonnegative().optional(),
      stateId: z.string().regex(/^\d+:\d+(:\d+)?$/).optional(),
      folders: z.array(repoPath).optional(),
      manifest: z.boolean().optional(),
    })
    // A rollback restores each key from its value, or deletes the key when the value is null. So a key is never a
    // state path (.git, node_modules, izzy-ds's own files), and a value is only this transaction's staged copy.
    .superRefine((pending, ctx) => {
      if (!DIGEST_PATTERN.test(pending.id)) return;
      for (const [key, value] of Object.entries(pending.backups)) {
        if (isStatePath(key)) ctx.addIssue({ code: 'custom', path: ['backups', key], message: 'is a state path, which is never backed up or restored' });
        else if (value !== null && value !== backupPath(pending.id, key)) {
          ctx.addIssue({ code: 'custom', path: ['backups', key], message: `must be null or ${backupPath(pending.id, key)}` });
        }
      }
      // round 15, row 4: a folder a round-15 journal lists is never izzy-ds's state either
      for (const [i, folder] of (pending.folders ?? []).entries()) {
        if (isStatePath(folder)) ctx.addIssue({ code: 'custom', path: ['folders', i], message: 'is a state path, which the apply never creates' });
      }
    })
    .nullable(),
});

function validate(json: unknown): Journal {
  const problem = jsonValueProblem(json);
  if (problem) throw new PlanError('invalid', `${JOURNAL_PATH}: ${problem}`);
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new PlanError('invalid', `${JOURNAL_PATH}: ${issue.path.join('.') || '(root)'}: ${issue.message}`);
  }
  return parsed.data as Journal;
}

/**
 * The journal as this process last read or wrote it (issue #234): `digest` is of the file's bytes, null when there was none.
 * Every write of the journal happens only while the file still holds it (apply.ts, writeJournal). `tried`: the digest of a
 * write that got as far as its rename; if it then failed, the file holds one or the other.
 */
export interface JournalOnDisk {
  journal: Journal;
  digest: string | null;
  tried?: string;
}

/** The journal, or `{ version: 1, entries: [], pending: null }` when absent; anything malformed, or a directory in its place, is PlanError('invalid'). */
export async function loadJournal(root: string): Promise<Journal> {
  return (await readJournal(root)).journal;
}
/** loadJournal's journal with the digest of the very bytes it was parsed from. */
export async function readJournal(root: string): Promise<JournalOnDisk> {
  let data: Uint8Array;
  try {
    data = await readBytesSafe(root, JOURNAL_PATH);
  } catch (e) {
    if (codeOf(e) === 'ENOENT') {
      await assertStateDirNotFile(root); // Windows: a file at .izzy-ds reads as ENOENT, not ENOTDIR
      return { journal: { version: 1, entries: [], pending: null }, digest: null };
    }
    if (isDirectoryRead(e)) throw directoryInTheWay(JOURNAL_PATH);
    // a file at .izzy-ds, where the folder should be
    if (codeOf(e) === 'ENOTDIR') throw fileInTheWay('.izzy-ds');
    throw e;
  }
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8'));
  } catch (e) {
    throw new PlanError('invalid', `${JOURNAL_PATH} is not valid JSON: ${(e as Error).message}`);
  }
  return { journal: validate(json), digest: sha256(data) };
}

/**
 * Writes the journal as prettyJson, after the same validation loadJournal applies; `temp` is the temp name the apply
 * derives for it (round 8, row 6: swept by that name, never a pattern), and `mode` its permission bits, set before it is
 * renamed into place (round 15, row 5).
 */
/** The journal's bytes as saveJournal writes them (a remove's record binds the digest of the journal it commits: review 1, R01). */
export const journalText = (j: Journal): string => prettyJson(validate(j));

/** `beforeRename`: what must still hold when the journal takes its place (writeFileSafe; issues #223 and #234). */
export async function saveJournal(root: string, j: Journal, temp?: string, mode?: number, beforeRename?: () => Promise<void>): Promise<void> {
  await writeFileSafe(root, JOURNAL_PATH, journalText(j), { ...(temp === undefined ? {} : { temp }), ...(mode === undefined ? {} : { mode }), ...(beforeRename === undefined ? {} : { beforeRename }) });
}
