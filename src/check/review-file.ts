// The one accessor of review records (`.izzy-ds/reviews/<kebab>.json`): `izzy-ds attest` writes through it, and the
// attestation check reads a record and digests a built-from child's record through it (review round 1: A01, A06, A10).
//
// A record is reached only through real folders spelled exactly `.izzy-ds` and `reviews`, and is itself a regular file
// spelled exactly as reviewPath spells it. safe-fs alone follows a symlink that stays inside the repo (resolveInside
// realpaths the path), so `.izzy-ds/reviews -> docs/reviews` would let attest write `docs/reviews/button.json`, and a
// case-insensitive file system would read `Button.json` for `button.json` where a case-sensitive one finds nothing.
// Each segment is therefore looked up in its parent's listing (an exact name; a folded match is refused with the name
// on disk, so every file system gives the same answer) and checked by its own entry type, never through a link.
// Reads and writes are capped at REVIEW_MAX_BYTES; the read uses safe-fs' capped, no-follow descriptor read.
// What it can't close: a folder swapped for a link between this walk and the read or write (safe-fs then still keeps
// the access inside the repo).
import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { readBytesCapped, resolveInside, writeFileSafe } from '../core/safe-fs.js';
import { fold } from './files.js';

/** 4 MiB: a record lists one line per reviewed file; tens of thousands of files fit. */
export const REVIEW_MAX_BYTES = 4 * 1024 * 1024;

export type ReviewRead =
  | { kind: 'ok'; bytes: Uint8Array }
  | { kind: 'missing' }
  | { kind: 'refused'; reason: string }
  | { kind: 'too-large' };

export class ReviewFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReviewFileError';
  }
}

const tooLarge = (rel: string): string => `${rel} is too large: a review record is at most ${REVIEW_MAX_BYTES} bytes`;

type Walk = { kind: 'ok' } | { kind: 'missing' } | { kind: 'refused'; reason: string };

async function walk(root: string, rel: string): Promise<Walk> {
  let dir = await resolveInside(root, '.');
  const segments = rel.split('/');
  for (const [i, segment] of segments.entries()) {
    const shown = segments.slice(0, i + 1).join('/');
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'missing' };
      throw err;
    }
    const entry = entries.find((e) => e.name === segment);
    if (entry === undefined) {
      const other = entries.find((e) => fold(e.name) === fold(segment));
      if (other === undefined) return { kind: 'missing' };
      const onDisk = [...segments.slice(0, i), other.name].join('/');
      return { kind: 'refused', reason: `${onDisk} is spelled otherwise than ${shown}; rename it to ${segment}` };
    }
    const last = i === segments.length - 1;
    if (entry.isSymbolicLink()) return { kind: 'refused', reason: `${shown} is a symlink; a review record is read and written only through real folders and files` };
    if (!last && !entry.isDirectory()) return { kind: 'refused', reason: `${shown} is not a folder` };
    if (last && !entry.isFile()) return { kind: 'refused', reason: `${shown} is not a regular file` };
    dir = path.join(dir, segment);
  }
  return { kind: 'ok' };
}

/** The record at `rel` (a reviewPath), or why it can't be read. Throws only on an unexpected file-system error. */
export async function readReviewFile(root: string, rel: string): Promise<ReviewRead> {
  const w = await walk(root, rel);
  if (w.kind !== 'ok') return w;
  const { bytes, tooLarge: over } = await readBytesCapped(root, rel, REVIEW_MAX_BYTES);
  return over ? { kind: 'too-large' } : { kind: 'ok', bytes };
}

/** A one-line description of a read that isn't `ok`, for a finding or a refusal. */
export function reviewReadProblem(rel: string, r: Exclude<ReviewRead, { kind: 'ok' }>): string {
  return r.kind === 'missing' ? `${rel} is missing` : r.kind === 'too-large' ? tooLarge(rel) : r.reason;
}

/** Writes the record at `rel` (a reviewPath). Throws ReviewFileError when the path or the size is refused. */
export async function writeReviewFile(root: string, rel: string, text: string): Promise<void> {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > REVIEW_MAX_BYTES) throw new ReviewFileError(tooLarge(rel));
  const w = await walk(root, rel);
  if (w.kind === 'refused') throw new ReviewFileError(w.reason);
  await writeFileSafe(root, rel, bytes);
}
