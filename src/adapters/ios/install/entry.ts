// The app-entry edit (Plan 5 Task 10 step 7): add `import IzzyDSGallery` and `.izzyDSGallery(IzzyGalleryStates.self)` to
// the one `@main` App. The Swift checker's `entry` subcommand answers everything, in bytes (Entry.swift; review H10-H12):
// where the import line goes, whether IzzyDSGallery is imported, whether the root view already carries the modifier,
// and where the modifier goes. This file only reads the candidates, asks the checker about each, checks that its offsets
// are in range, on character boundaries and in order, and adds what is missing by bytes; it searches no text for the
// edit and counts no lines. Every refusal is an IosInstallError naming the file and the two lines to add by hand.
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { PlanStep } from '../../../core/seams.js';
import { isRepoPath, readBytesCapped, resolveInside } from '../../../core/safe-fs.js';
import type { IosDeps } from '../deps.js';
import { mainIsNonAppClass } from '../detect.js';
import type { IosOptions } from '../options.js';
import { spawnChecker } from '../source/checker.js';
import { MAX_SWIFT_BYTES } from '../source/inputs.js';
import { IosInstallError } from './error.js';

export const GALLERY_IMPORT = 'import IzzyDSGallery';
export const GALLERY_MODIFIER = '.izzyDSGallery(IzzyGalleryStates.self)';
/** The version of the checker's `entry` request and answer (Entry.swift `entryVersion`). */
export const ENTRY_PROTOCOL = 2;
const MAIN = new TextEncoder().encode('@main');

export const BY_HAND = `add \`${GALLERY_IMPORT}\` after its imports and \`${GALLERY_MODIFIER}\` to the root view inside its WindowGroup by hand`;

const answerSchema = z.strictObject({
  version: z.literal(ENTRY_PROTOCOL),
  found: z.boolean(),
  importOffset: z.number().int().nonnegative(),
  importMessage: z.string().optional(),
  galleryImported: z.boolean(),
  modifierApplied: z.boolean(),
  modifierOffset: z.number().int().nonnegative(),
  message: z.string().optional(),
});
type EntryAnswer = z.infer<typeof answerSchema>;

interface Candidate { file: string; bytes: Uint8Array; text: string }

/**
 * Refuses a path that is not repo-relative (isRepoPath), or any of whose components (below `root`) is a link: the edit must land in the file the plan names.
 * `advice` ends the message (default: the two entry lines to add by hand).
 */
export async function refuseLinks(root: string, rel: string, advice = BY_HAND): Promise<void> {
  // Review H14: the path's form is checked before any file system call, so a path that leaves the repository is never walked.
  if (!isRepoPath(rel)) throw new IosInstallError(rel === '' ? undefined : rel, `${JSON.stringify(rel)} is not a repo-relative path (no "..", ".", empty segment or absolute form), so izzy-ds doesn't read it; ${advice}`);
  const base = await resolveInside(root, '.');
  const parts = rel.split('/');
  for (let i = 1; i <= parts.length; i++) {
    const at = parts.slice(0, i).join('/');
    const st = await lstat(path.join(base, ...parts.slice(0, i))).catch(() => null);
    if (st?.isSymbolicLink()) throw new IosInstallError(rel, `is reached through a link (${at}); izzy-ds edits only a file inside the repository that is not reached through a link, so ${advice}`);
  }
}

function contains(bytes: Uint8Array, needle: Uint8Array): boolean {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).indexOf(needle) !== -1;
}

async function readCandidates(root: string, sources: readonly string[]): Promise<Candidate[]> {
  const out: Candidate[] = [];
  for (const file of sources) {
    await refuseLinks(root, file);
    const { bytes, tooLarge } = await readBytesCapped(root, file, MAX_SWIFT_BYTES);
    if (tooLarge) throw new IosInstallError(file, `is larger than ${MAX_SWIFT_BYTES / 1024 / 1024} MiB, so izzy-ds can't tell whether it is the app's entry file; if it is, ${BY_HAND}`);
    if (!contains(bytes, MAIN)) continue;
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      throw new IosInstallError(file, `holds @main but is not UTF-8 text, so izzy-ds doesn't edit it; if it is the app's entry file, ${BY_HAND}`);
    }
    out.push({ file, bytes, text });
  }
  return out;
}

async function ask(root: string, c: Candidate, deps: IosDeps): Promise<EntryAnswer> {
  let raw: unknown;
  try {
    raw = await spawnChecker('entry', ['--request', '-'], deps, root, JSON.stringify({ version: ENTRY_PROTOCOL, file: c.file, text: c.text }));
  } catch (err) {
    throw new IosInstallError(c.file, `${(err as Error).message}; ${BY_HAND}`);
  }
  const parsed = answerSchema.safeParse(raw);
  if (!parsed.success) throw new IosInstallError(c.file, `the Swift checker's answer doesn't fit what izzy-ds asked (${parsed.error.issues[0]?.message ?? 'unknown shape'}); ${BY_HAND}`);
  return parsed.data;
}

/** The edited text, adding only what the checker says is missing, at its byte offsets; null when nothing is. */
function edit(c: Candidate, a: EntryAnswer): string | null {
  const misfit = (what: string) => new IosInstallError(c.file, `the Swift checker's answer doesn't fit the file (${what}); ${BY_HAND}`);
  const n = c.bytes.length;
  const inChar = (at: number) => at < n && (c.bytes[at]! & 0xc0) === 0x80;
  const inserts: { at: number; text: string }[] = [];
  if (!a.modifierApplied) {
    const off = a.modifierOffset;
    if (off < 1 || off > n) throw misfit(`offset ${off} is outside its ${n} bytes`);
    if (inChar(off)) throw misfit(`offset ${off} is inside a character`);
    inserts.push({ at: off, text: GALLERY_MODIFIER });
  }
  if (!a.galleryImported) {
    const at = a.importOffset;
    if (at === 0) throw new IosInstallError(c.file, `izzy-ds can't place the import safely (${a.importMessage ?? 'no reason given'}); ${BY_HAND}`);
    if (at > n) throw misfit(`import offset ${at} is outside its ${n} bytes`);
    if (c.bytes[at - 1] !== 0x0a) throw misfit(`import offset ${at} is not the start of a line`);
    if (!a.modifierApplied && at > a.modifierOffset) throw misfit(`import offset ${at} is after the modifier's offset ${a.modifierOffset}`);
    const eol = at >= 2 && c.bytes[at - 2] === 0x0d ? '\r\n' : '\n';
    inserts.push({ at, text: `${GALLERY_IMPORT}${eol}` });
  }
  if (inserts.length === 0) return null;
  let out = Buffer.from(c.bytes);
  for (const ins of inserts.sort((x, y) => y.at - x.at)) {
    out = Buffer.concat([out.subarray(0, ins.at), Buffer.from(ins.text, 'utf8'), out.subarray(ins.at)]);
  }
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(out);
}

/**
 * The `integrate` step that wires the gallery into the app's entry file, or null when the checker finds both the import
 * and the modifier on the root view. Candidates are the `sources` (repo-relative) holding `@main`. Off macOS, and for
 * every shape the checker doesn't locate, an IosInstallError naming the file and both lines; nothing is spawned off macOS.
 */
export async function entryEdit(root: string, _o: IosOptions, sources: string[], deps: IosDeps): Promise<PlanStep | null> {
  const candidates = await readCandidates(root, sources);
  if (candidates.length === 0) throw new IosInstallError(undefined, `no Swift source holds @main, so izzy-ds can't find the app's entry file; in it, ${BY_HAND}`);
  // An app delegate class (mainIsNonAppClass: positive evidence only, never detection's rule) has no WindowGroup to wire,
  // so the advice to add the lines by hand would be wrong; on any host, nothing spawned. Anything else asks the checker.
  if (candidates.every((c) => mainIsNonAppClass(c.text))) {
    const files = candidates.map((c) => c.file);
    throw new IosInstallError(files.length === 1 ? files[0] : undefined, `this app is not a SwiftUI app: ${files.length === 1 ? 'its @main type is' : `the @main types in ${files.join(', ')} are`} an app delegate class, not a SwiftUI App, and izzy-ds sets up an iOS app only when its entry is a SwiftUI App; UIKit, React Native and Flutter apps are not in this version`);
  }
  if (deps.os !== 'darwin') {
    throw new IosInstallError(candidates[0]!.file, `the Swift checker that locates the edit runs only on macOS; run this on a Mac, or ${BY_HAND}`);
  }
  const answers: { c: Candidate; a: EntryAnswer }[] = [];
  for (const c of candidates) answers.push({ c, a: await ask(root, c, deps) });
  const found = answers.filter((x) => x.a.found);
  if (found.length > 1) {
    throw new IosInstallError(undefined, `several files hold an @main App: ${found.map((x) => x.c.file).join(', ')}; in the app's entry file, ${BY_HAND}`);
  }
  if (found.length === 0) {
    const why = answers.map((x) => `${x.c.file}: ${x.a.message ?? 'no @main App'}`).join('; ');
    throw new IosInstallError(answers.length === 1 ? answers[0]!.c.file : undefined, `izzy-ds doesn't edit this entry file (${why}); ${BY_HAND}`);
  }
  const { c, a } = found[0]!;
  const after = edit(c, a);
  if (after === null) return null;
  const what = a.galleryImported
    ? `apply \`${GALLERY_MODIFIER}\` to the app's root view (IzzyDSGallery is already imported)`
    : a.modifierApplied
      ? `add \`${GALLERY_IMPORT}\` (the root view already applies the gallery modifier)`
      : `add \`${GALLERY_IMPORT}\` and apply \`${GALLERY_MODIFIER}\` to the app's root view`;
  return { kind: 'integrate', path: c.file, before: c.text, after, description: `Show the izzy-ds gallery in debug builds: ${what}` };
}
