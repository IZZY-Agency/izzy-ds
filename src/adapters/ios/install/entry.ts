// The app-entry edit (Plan 5 Task 10 step 7): add `import IzzyDSGallery` and `.izzyDSGallery(IzzyGalleryStates.self)` to
// the one `@main` App. The Swift checker's `entry` subcommand locates both places (Entry.swift); this file only reads the
// candidates, asks the checker about each, checks that its answer fits the bytes it was given, and makes the edit by
// bytes. Every refusal is an IosInstallError naming the file and the two lines to add by hand.
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { PlanStep } from '../../../core/seams.js';
import { isRepoPath, readBytesCapped, resolveInside } from '../../../core/safe-fs.js';
import type { IosDeps } from '../deps.js';
import type { IosOptions } from '../options.js';
import { CHECKER_PROTOCOL, spawnChecker } from '../source/checker.js';
import { MAX_SWIFT_BYTES } from '../source/inputs.js';
import { IosInstallError } from './error.js';

export const GALLERY_IMPORT = 'import IzzyDSGallery';
export const GALLERY_MODIFIER = '.izzyDSGallery(IzzyGalleryStates.self)';
const WIRED = '.izzyDSGallery(';
const MAIN = new TextEncoder().encode('@main');

export const BY_HAND = `add \`${GALLERY_IMPORT}\` after its imports and \`${GALLERY_MODIFIER}\` to the root view inside its WindowGroup by hand`;

const answerSchema = z.strictObject({
  version: z.literal(CHECKER_PROTOCOL),
  found: z.boolean(),
  importLine: z.number().int().nonnegative(),
  modifierOffset: z.number().int().nonnegative(),
  galleryImported: z.boolean(),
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
    raw = await spawnChecker('entry', ['--request', '-'], deps, root, JSON.stringify({ version: CHECKER_PROTOCOL, file: c.file, text: c.text }));
  } catch (err) {
    throw new IosInstallError(c.file, `${(err as Error).message}; ${BY_HAND}`);
  }
  const parsed = answerSchema.safeParse(raw);
  if (!parsed.success) throw new IosInstallError(c.file, `the Swift checker's answer doesn't fit what izzy-ds asked (${parsed.error.issues[0]?.message ?? 'unknown shape'}); ${BY_HAND}`);
  return parsed.data;
}

const LINE_BREAK = /\r\n|\r|\n/g;

/** Byte offset where line `n + 1` starts (after line n's terminator), and that terminator; n = 0 → the top of the file. */
function afterLine(text: string, n: number): { at: number; eol: string } | null {
  const breaks = [...text.matchAll(LINE_BREAK)];
  if (n === 0) return { at: 0, eol: breaks[0]?.[0] ?? '\n' };
  const last = breaks.at(-1);
  const endsWithBreak = last !== undefined && last.index + last[0].length === text.length;
  const lines = breaks.length + (endsWithBreak || text === '' ? 0 : 1);
  if (n > lines) return null;
  const br = breaks[n - 1];
  if (br === undefined) return { at: Buffer.byteLength(text), eol: '' }; // the last line has no terminator
  return { at: Buffer.byteLength(text.slice(0, br.index + br[0].length)), eol: br[0] };
}

function edit(c: Candidate, a: EntryAnswer): string {
  const misfit = (what: string) => new IosInstallError(c.file, `the Swift checker's answer doesn't fit the file (${what}); ${BY_HAND}`);
  const off = a.modifierOffset;
  if (off < 1 || off > c.bytes.length) throw misfit(`offset ${off} is outside its ${c.bytes.length} bytes`);
  if (off < c.bytes.length && (c.bytes[off]! & 0xc0) === 0x80) throw misfit(`offset ${off} is inside a character`);
  const inserts: { at: number; text: string }[] = [{ at: off, text: GALLERY_MODIFIER }];
  if (!a.galleryImported) {
    const line = afterLine(c.text, a.importLine);
    if (line === null) throw misfit(`line ${a.importLine} is past its end`);
    const eol = line.eol === '' ? '\n' : line.eol;
    inserts.push({ at: line.at, text: line.eol === '' ? `${eol}${GALLERY_IMPORT}` : `${GALLERY_IMPORT}${eol}` });
  }
  let out = Buffer.from(c.bytes);
  for (const ins of inserts.sort((x, y) => y.at - x.at)) {
    out = Buffer.concat([out.subarray(0, ins.at), Buffer.from(ins.text, 'utf8'), out.subarray(ins.at)]);
  }
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(out);
}

/**
 * The `integrate` step that wires the gallery into the app's entry file, or null when a candidate already applies
 * `.izzyDSGallery(`. Candidates are the `sources` (repo-relative) holding `@main`. Off macOS, and for every shape the
 * checker doesn't locate, an IosInstallError naming the file and both lines; nothing is spawned off macOS.
 */
export async function entryEdit(root: string, _o: IosOptions, sources: string[], deps: IosDeps): Promise<PlanStep | null> {
  const candidates = await readCandidates(root, sources);
  if (candidates.some((c) => c.text.includes(WIRED))) return null;
  if (candidates.length === 0) throw new IosInstallError(undefined, `no Swift source holds @main, so izzy-ds can't find the app's entry file; in it, ${BY_HAND}`);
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
  return {
    kind: 'integrate',
    path: c.file,
    before: c.text,
    after: edit(c, a),
    description: a.galleryImported
      ? `Show the izzy-ds gallery in debug builds: apply \`${GALLERY_MODIFIER}\` to the app's root view (IzzyDSGallery is already imported)`
      : `Show the izzy-ds gallery in debug builds: add \`${GALLERY_IMPORT}\` and apply \`${GALLERY_MODIFIER}\` to the app's root view`,
  };
}
