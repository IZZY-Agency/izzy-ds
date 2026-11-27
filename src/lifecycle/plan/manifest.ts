// .izzy-ds/manifest.json: the checksums of every kit-managed file and managed block izzy-ds wrote (spec §9.3). A kit
// file whose digest no longer matches was modified locally and is never overwritten (finalize.ts).
import { z } from 'zod';
import { isRepoPath, readTextSafe, writeFileSafe } from '../../core/safe-fs.js';
import { findPoisonedKey, prettyJson } from '../json.js';
import { MARKER_PATTERN } from './blocks.js';
import { DIGEST_PATTERN, MANIFEST_PATH, assertStateDirNotFile, directoryInTheWay, fileInTheWay, isDirectoryRead, isKitAuthoredPath, isProjectEditPath, isStatePath } from './paths.js';
import { PlanError, type AgentId } from './types.js';
import { codeOf } from '../errno.js';

export { MANIFEST_PATH } from './paths.js';

export interface KitManifest {
  version: 1;
  kit: string; // izzy-ds version that last applied
  // kit-managed files; source = the create step's Plan 0 `source` (package-relative origin), null when the step had none
  files: Record<string, { digest: string; source: string | null }>;
  blocks: Record<string, string>; // blockKey -> blockDigest
  // What the impeccable install step left on disk (owner ruling 2026-11-27): `npx impeccable@<pin> install` downloads the
  // current skill bundle, not the pinned one, so the bundle version is read from the installed skill files after the run
  // step and recorded per agent, with the installer pin that was run. Absent: nothing recorded (an older manifest, or
  // impeccable installed by hand).
  impeccable?: ImpeccableRecord;
}
export interface ImpeccableRecord {
  installer: string; // the pin the install ran at (compat.tools.impeccable)
  bundles: Partial<Record<AgentId, string>>; // the SKILL.md version each agent's install held afterwards
}

export function blockKey(path: string, marker: string): string {
  return `${path}#${marker}`;
}

const repoPath = z.string().refine(isRepoPath, { message: 'must be a repo-relative POSIX path' });
// a kit file has a kit-authored name, and is never a state path (izzy-ds's own files, .git, node_modules)
const kitPath = z
  .string()
  .refine(isKitAuthoredPath, { message: "must be a kit-authored path (ASCII letters, digits, '.', '_', '-', '[', ']')" })
  .refine((p) => !isStatePath(p), { message: 'must not be a state path (izzy-ds state, .git or node_modules)' });
const digest = z.string().regex(DIGEST_PATTERN, { message: 'must be sha256:<64 lowercase hex characters>' });
// '<path>#<marker>': split at the last '#', since a marker never holds one and a path may. The host is a project file
// the kit edits (a managed block), so a project-edit path.
const isBlockKey = (k: string): boolean => {
  const at = k.lastIndexOf('#');
  return at > 0 && isProjectEditPath(k.slice(0, at)) && !isStatePath(k.slice(0, at)) && MARKER_PATTERN.test(k.slice(at + 1));
};

// SemVer 2.0.0 exactly (semver.org, its own suggested regular expression): no leading zero in a core number or in a
// numeric prerelease identifier, so `01.2.3` and `1.2.3-01` are refused. The one validator of an impeccable version,
// shared by this schema and impeccable.ts's skill reader (PR #21 review), bounded so a planted value stays short.
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
export const MAX_SEMVER = 64;
/** True for a strict SemVer 2.0.0 version of at most MAX_SEMVER characters. */
export const isStrictSemver = (v: string): boolean => v.length <= MAX_SEMVER && SEMVER.test(v);
const version = z.string().refine(isStrictSemver, { message: `must be a SemVer 2.0.0 version of at most ${MAX_SEMVER} characters` });
const impeccableRecord = z.strictObject({
  installer: version,
  bundles: z.strictObject({ 'claude-code': version.optional(), codex: version.optional(), cursor: version.optional() }),
});

const schema = z.strictObject({
  version: z.literal(1),
  kit: z.string(),
  files: z.record(kitPath, z.strictObject({ digest, source: repoPath.nullable() })),
  blocks: z.record(z.string().refine(isBlockKey, { message: 'must be <repo-relative path>#<marker>, not on a state path' }), digest),
  impeccable: impeccableRecord.optional(),
});

function validate(json: unknown): KitManifest {
  const poisoned = findPoisonedKey(json);
  if (poisoned) throw new PlanError('invalid', `${MANIFEST_PATH}: ${poisoned}: forbidden key`);
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new PlanError('invalid', `${MANIFEST_PATH}: ${issue.path.join('.') || '(root)'}: ${issue.message}`);
  }
  return parsed.data as KitManifest;
}

/** The manifest, or `{ version: 1, kit: '', files: {}, blocks: {} }` when absent; anything malformed, or a directory in its place, is PlanError('invalid'). */
export async function loadManifest(root: string): Promise<KitManifest> {
  let text: string;
  try {
    text = await readTextSafe(root, MANIFEST_PATH);
  } catch (e) {
    if (codeOf(e) === 'ENOENT') {
      await assertStateDirNotFile(root); // Windows: a file at .izzy-ds reads as ENOENT, not ENOTDIR
      return { version: 1, kit: '', files: {}, blocks: {} };
    }
    if (isDirectoryRead(e)) throw directoryInTheWay(MANIFEST_PATH);
    // a file at .izzy-ds, where the folder should be
    if (codeOf(e) === 'ENOTDIR') throw fileInTheWay('.izzy-ds');
    throw e;
  }
  return parseManifest(text);
}

/** The manifest `text` holds, as loadManifest reads it (null: none); anything malformed is PlanError('invalid'). */
export function parseManifest(text: string | null): KitManifest {
  if (text === null) return { version: 1, kit: '', files: {}, blocks: {} };
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new PlanError('invalid', `${MANIFEST_PATH} is not valid JSON: ${(e as Error).message}`);
  }
  return validate(json);
}

/** The bytes saveManifest writes for `m`, after the same validation loadManifest applies. */
export function manifestText(m: KitManifest): string {
  return prettyJson(validate(m));
}

/** Writes the manifest; `temp` is the temp name the apply derives for it (round 8, row 6: swept by that name, never a pattern). */
export async function saveManifest(root: string, m: KitManifest, temp?: string): Promise<void> {
  await writeFileSafe(root, MANIFEST_PATH, manifestText(m), temp === undefined ? {} : { temp });
}
