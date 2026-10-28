// .izzy-ds/journal.json: every applied plan's integration edits with their exact before and after, the commands it
// ran and the files it created or deleted, so `remove` can undo them (spec §9.3); plus the pending transaction an
// interrupted apply resumes or rolls back (Task 3).
import { z } from 'zod';
import { isRepoPath, readTextSafe, writeFileSafe } from '../../core/safe-fs.js';
import { findPoisonedKey, prettyJson } from '../json.js';
import { reversalSchema } from './plan-file.js';
import { PlanError, type LifecycleCommand, type Reversal } from './types.js';

export const JOURNAL_PATH = '.izzy-ds/journal.json';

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
}
export interface PendingTransaction {
  id: string;
  startedAt: string;
  done: number[];
  backups: Record<string, string | null>; // touched path -> its staged copy, or null when it was absent
}
export interface Journal {
  version: 1;
  entries: JournalEntry[];
  pending: PendingTransaction | null;
}

const repoPath = z.string().refine(isRepoPath, { message: 'must be a repo-relative POSIX path' });
const fileRecord = z.strictObject({ path: repoPath, digest: z.string() });

const schema = z.strictObject({
  version: z.literal(1),
  entries: z.array(
    z.strictObject({
      id: z.string(),
      command: z.enum(['init', 'adopt', 'sync', 'update', 'migrate', 'remove']),
      phase: z.string(),
      appliedAt: z.string(),
      kitVersion: z.string(),
      edits: z.array(z.strictObject({ path: repoPath, before: z.string(), after: z.string(), description: z.string(), reverse: reversalSchema.optional() })),
      runs: z.array(z.array(z.string())),
      created: z.array(fileRecord),
      deleted: z.array(fileRecord),
    }),
  ),
  pending: z
    .strictObject({
      id: z.string(),
      startedAt: z.string(),
      done: z.array(z.number().int().nonnegative()),
      backups: z.record(repoPath, repoPath.nullable()),
    })
    .nullable(),
});

function validate(json: unknown): Journal {
  const poisoned = findPoisonedKey(json);
  if (poisoned) throw new PlanError('invalid', `${JOURNAL_PATH}: ${poisoned}: forbidden key`);
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new PlanError('invalid', `${JOURNAL_PATH}: ${issue.path.join('.') || '(root)'}: ${issue.message}`);
  }
  return parsed.data as Journal;
}

/** The journal, or `{ version: 1, entries: [], pending: null }` when absent; anything malformed is PlanError('invalid'). */
export async function loadJournal(root: string): Promise<Journal> {
  let text: string;
  try {
    text = await readTextSafe(root, JOURNAL_PATH);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, entries: [], pending: null };
    throw e;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new PlanError('invalid', `${JOURNAL_PATH} is not valid JSON: ${(e as Error).message}`);
  }
  return validate(json);
}

/** Writes the journal as prettyJson, after the same validation loadJournal applies. */
export async function saveJournal(root: string, j: Journal): Promise<void> {
  await writeFileSafe(root, JOURNAL_PATH, prettyJson(validate(j)));
}
