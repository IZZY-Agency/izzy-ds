// The `record` step (issue #207): a kit file already holds what izzy-ds would write, while the manifest records another
// digest for it, so apply records the file's digest and writes no byte of it. Nothing written means no write guard runs, so
// what a write would have checked, and the entry the plan was made against, are checked here: by finalizePlan and writePlan,
// and by applyPlan under its lock, before its transaction starts and right before it saves the manifest.
import { UnsafePathError, readBytesSafe, sha256 } from '../../core/safe-fs.js';
import { walkRealPath, type RealPath } from '../../check/real-path.js';
import type { KitManifest } from './manifest.js';
import { MANIFEST_PATH } from './manifest.js';
import { KIT_THROUGH_LINK_WHY, kitPathTrusted, realRepoPath } from './ownership.js';
import type { ApplyStep, Plan } from './types.js';

export type RecordStep = Extract<ApplyStep, { kind: 'record' }>;
type Entry = KitManifest['files'][string];

export const recordSteps = (plan: Pick<Plan, 'steps'>): RecordStep[] => plan.steps.filter((s) => s.kind === 'record');

/** What the plan says of a record step. The manifest is a file of the repository, so there is a change to commit. */
export const recordNote = (p: string) =>
  `no byte of ${p} changes: it already holds what izzy-ds would write. For it, apply changes ${MANIFEST_PATH} alone, a file of this repository, which then records the file's digest; commit that change`;

// The walk to `p`, following links only for the spelling: what a link may lead to is the ownership walk's (finalizePlan),
// which also refuses a link outside the repository; null for a path that leaves it.
async function walk(root: string, p: string): Promise<RealPath | null> {
  try {
    return await walkRealPath(root, p, 'file', { throughLinks: true });
  } catch (e) {
    if (e instanceof UnsafePathError) return null;
    throw e;
  }
}

/**
 * R08: the spelling on disk of `p` when an existing segment of it, the leaf included, is spelled otherwise (a folded match,
 * on every file system: walkRealPath), else null.
 */
export async function spelledOnDisk(root: string, p: string): Promise<string | null> {
  const w = await walk(root, p);
  return w !== null && w.kind === 'refused' && w.problem === 'spelling' ? w.at : null;
}

/**
 * Why `step`'s file can't be recorded as the kit's now, or null: a regular file at its exact name, through no link but an
 * agent folder's, in the very place the plan found it. A link that leads to another copy of the same bytes passes every
 * other check, and equal bytes are all that says the file is the kit's, so the place is part of the plan.
 */
export async function unrecordable(root: string, step: Pick<RecordStep, 'path' | 'real'>): Promise<string | null> {
  const p = step.path;
  const w = await walk(root, p);
  if (w === null) return 'leads out of the repository now';
  if (w.kind === 'missing') return 'is missing now';
  if (w.kind === 'refused') {
    if (w.problem === 'spelling') return `is spelled ${w.at} on disk now`;
    return w.problem === 'symlink' ? 'is a link now, not the file izzy-ds wrote' : 'is not a regular file now';
  }
  if (!(await kitPathTrusted(root, p))) return `is not the kit's file now: ${KIT_THROUGH_LINK_WHY}`;
  const real = await realRepoPath(root, p);
  return real === step.real ? null : `leads to ${real} now, and the plan was made for ${step.real}`;
}

/**
 * The digest of what `step`'s place holds, read there and not through the path's link again (a link moved since the place was
 * checked would give another copy's); undefined when it can't be read.
 */
export const digestInPlace = (root: string, step: Pick<RecordStep, 'real'>): Promise<string | undefined> =>
  readBytesSafe(root, step.real).then(sha256, () => undefined);

const same = (a: Entry | undefined, b: Entry) => a !== undefined && a.digest === b.digest && a.source === b.source;
const entryOf = (m: KitManifest, p: string): Entry | undefined => (Object.hasOwn(m.files, p) ? m.files[p] : undefined);

/** Whether `m` holds the entry `step` was planned against. */
export const expectsEntry = (m: KitManifest, step: RecordStep): boolean => same(entryOf(m, step.path), step.was);
/** Whether `m` holds the entry `step` records: an apply stopped after it saved the manifest. */
export const holdsEntry = (m: KitManifest, step: RecordStep): boolean => same(entryOf(m, step.path), { digest: step.digest, source: step.source });
