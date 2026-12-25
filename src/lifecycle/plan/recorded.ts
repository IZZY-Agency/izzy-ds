// The `record` step (issue #207): a kit file already holds what izzy-ds would write, while the manifest records another
// digest for it, so apply records the file's digest and writes no byte of it. Nothing written means no write guard runs, so
// what a write would have checked, and the entry the plan was made against, are checked here: by finalizePlan and writePlan,
// and by applyPlan under its lock, before its transaction starts and right before it saves the manifest.
//
// Every file step's place (issue #224) is held and compared here too: a path through a linked folder leads elsewhere once the
// link is moved, and a copy with the same bytes there passes every other check.
import { UnsafePathError, readBytesSafe, sha256 } from '../../core/safe-fs.js';
import { walkRealPath, type RealPath } from '../../check/real-path.js';
import type { KitManifest } from './manifest.js';
import { MANIFEST_PATH } from './manifest.js';
import { KIT_THROUGH_LINK_WHY, kitPathTrusted, realRepoPath, symlinkOnPath, unresolvedLink } from './ownership.js';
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

/** A step that writes or deletes the file at its `path`. A `record` holds its place too, always; a config step never does. */
export type PlacedStep = Extract<ApplyStep, { path: string }>;
export const isPlaced = (s: ApplyStep): s is PlacedStep => s.kind !== 'run' && s.kind !== 'set-platform-config';

/**
 * `step` as the plan holds it: with the place its path leads to now when a folder on it is a link, else with none.
 * `realRoot`, here and in `moved`: the root's real path, resolved once by a caller that asks for every step.
 */
export async function withPlace(root: string, step: ApplyStep, realRoot?: string): Promise<ApplyStep> {
  if (!isPlaced(step) || step.kind === 'record') return step;
  if (await symlinkOnPath(root, step.path, realRoot)) return { ...step, real: await realRepoPath(root, step.path) };
  if (step.real === undefined) return step;
  const { real: _, ...plain } = step;
  return plain;
}

/** Where a step's file is read, written and deleted: its place, so a link moved after the check redirects nothing. */
export const placeIn = (step: ApplyStep, p: string): string => (isPlaced(step) ? (step.real ?? p) : p);

/** What is said of a path that runs through a link nothing can follow. */
export const throughUnresolved = (link: string): string => `runs through the link ${link}, which can't be resolved`;
// Why `p` can't be resolved inside the repository now.
async function unsafeWhy(root: string, p: string): Promise<string> {
  const link = await unresolvedLink(root, p);
  return link === null ? 'leads out of the repository now' : `${throughUnresolved(link)} now`;
}

// A folder on a step's path: whether a link is on it, and, once asked for, the place it leads to or why it leads to none.
interface Folder {
  linked: boolean;
  place?: { real: string } | { why: string };
}
async function placeNow(root: string, p: string): Promise<{ real: string } | { why: string }> {
  try {
    return { real: await realRepoPath(root, p) };
  } catch (e) {
    if (e instanceof UnsafePathError) return { why: await unsafeWhy(root, p) };
    throw e;
  }
}
/**
 * Why `step`'s path no longer leads to the place the plan was made for, or null. A step with no place was planned with no
 * linked folder on its path (or by a build from before the field), so a link there now is another place. `seen` holds each
 * folder's answer for one pass over a plan's steps.
 */
export async function moved(root: string, step: ApplyStep, realRoot?: string, seen: Map<string, Folder> = new Map()): Promise<string | null> {
  if (!isPlaced(step)) return null;
  const slash = step.path.lastIndexOf('/');
  const dir = step.path.slice(0, slash + 1);
  const leaf = step.path.slice(slash + 1);
  let folder = seen.get(dir);
  const probe = `${dir}x`; // any name: only the folder is resolved
  if (folder === undefined) seen.set(dir, (folder = { linked: await symlinkOnPath(root, probe, realRoot) }));
  // the usual step: planned with no link, and none is there, so its path is its place and nothing is resolved
  if (step.real === undefined && !folder.linked) return null;
  folder.place ??= await placeNow(root, probe);
  if ('why' in folder.place) return folder.place.why;
  const real = `${folder.place.real.slice(0, -1)}${leaf}`;
  if (step.real !== undefined) return real === step.real ? null : `leads to ${real} now, and the plan was made for ${step.real}`;
  return `leads to ${real} now, through a linked folder the plan doesn't name`;
}

/**
 * Why `step`'s file can't be recorded as the kit's now, or null: a regular file at its exact name, through no link but an
 * agent folder's, in the very place the plan found it. A link that leads to another copy of the same bytes passes every
 * other check, and equal bytes are all that says the file is the kit's, so the place is part of the plan.
 */
export async function unrecordable(root: string, step: RecordStep): Promise<string | null> {
  const p = step.path;
  const w = await walk(root, p);
  if (w === null) return unsafeWhy(root, p);
  if (w.kind === 'missing') return 'is missing now';
  if (w.kind === 'refused') {
    if (w.problem === 'spelling') return `is spelled ${w.at} on disk now`;
    return w.problem === 'symlink' ? 'is a link now, not the file izzy-ds wrote' : 'is not a regular file now';
  }
  if (!(await kitPathTrusted(root, p))) return `is not the kit's file now: ${KIT_THROUGH_LINK_WHY}`;
  return moved(root, step);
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
