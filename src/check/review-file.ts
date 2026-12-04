// The one accessor of review records (`.izzy-ds/reviews/<kebab>.json`): `izzy-ds attest` writes through it, and the
// attestation check reads a record and digests a built-from child's record through it (review round 1: A01, A06, A10).
//
// A record is reached only through real folders spelled exactly `.izzy-ds` and `reviews`, and is itself a regular file
// spelled exactly as reviewPath spells it (real-path.ts says why), so `.izzy-ds/reviews -> docs/reviews` never lets
// attest write `docs/reviews/button.json`. Reads and writes are capped at REVIEW_MAX_BYTES; the read uses safe-fs'
// capped, no-follow descriptor read.
import { readBytesCapped, writeFileSafe } from '../core/safe-fs.js';
import { walkRealPath } from './real-path.js';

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
  const w = await walkRealPath(root, rel, 'file');
  if (w.kind !== 'refused') return w;
  const reason =
    w.problem === 'spelling'
      ? `${w.at} is spelled otherwise than ${w.wanted}; rename it to ${w.name}`
      : w.problem === 'symlink'
        ? `${w.at} is a symlink; a review record is read and written only through real folders and files`
        : `${w.at} is not ${w.problem === 'not-folder' ? 'a folder' : 'a regular file'}`;
  return { kind: 'refused', reason };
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
