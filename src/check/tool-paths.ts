// Where a path a tool reported really is (shared by the Android and iOS adapters). Two steps, both explicit:
// 1. `reportedToAbsolute` turns what the report says into an absolute path on this platform. A `file:` URI is decoded as
//    a URI (url.fileURLToPath: percent escapes, drive letters, UNC hosts on Windows; any other host is refused). Any
//    other value is a raw path, kept literally (`#`, `?` and `%` are part of the name: detekt writes relative SARIF
//    `uri`s and Lint writes `file` attributes unencoded; see test/fixtures/android/reports/real/README.md). A relative
//    path needs the base it is relative to; without one it is unresolved, never guessed.
// 2. `resolveToolPath` gives it a repo-relative identity only after it resolves on the real file system (realpath, so
//    links and `..` are followed the way the OS follows them) to a regular file inside the real repository root, and
//    walkRealPath (src/check/real-path.ts) confirms each segment's spelling and the leaf's kind.
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { walkRealPath } from './real-path.js';

export type Absolute = { kind: 'absolute'; path: string } | { kind: 'unresolvable'; detail: string; needsBase?: true };

export type ReportedPath =
  | { kind: 'file'; file: string }
  | { kind: 'outside-root'; path: string }
  | { kind: 'missing'; path: string }
  | { kind: 'unresolvable'; detail: string };

const WINDOWS_ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\)/;

/** A `file:` URI or an absolute path as a platform path; `base` (absolute) resolves a relative one. */
export function reportedToAbsolute(reported: string, base: string | undefined, platform: NodeJS.Platform = process.platform): Absolute {
  const windows = platform === 'win32';
  const p = windows ? path.win32 : path.posix;
  if (reported === '') return { kind: 'unresolvable', detail: 'an empty path' };
  if (/^file:/i.test(reported)) {
    try {
      return { kind: 'absolute', path: fileURLToPath(reported, { windows }) };
    } catch (err) {
      return { kind: 'unresolvable', detail: `${JSON.stringify(reported)} is not a local file URI (${(err as Error).message})` };
    }
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]+:/.test(reported) && !WINDOWS_ABSOLUTE.test(reported)) {
    return { kind: 'unresolvable', detail: `${JSON.stringify(reported)} is a URI with a scheme other than file:` };
  }
  if (!windows && WINDOWS_ABSOLUTE.test(reported)) {
    return { kind: 'unresolvable', detail: `${JSON.stringify(reported)} is a Windows path, read on ${platform}` };
  }
  if (p.isAbsolute(reported)) return { kind: 'absolute', path: reported };
  if (base === undefined) return { kind: 'unresolvable', detail: `${JSON.stringify(reported)} is relative and no base was given for it`, needsBase: true };
  if (!p.isAbsolute(base)) return { kind: 'unresolvable', detail: `the base ${JSON.stringify(base)} is not absolute` };
  // joined as text, not path.join: `link/../A.kt` must reach the file system unnormalised (step 2 resolves it)
  return { kind: 'absolute', path: base.endsWith(p.sep) || base.endsWith('/') ? base + reported : base + p.sep + reported };
}

const errCode = (err: unknown): string | undefined => (err as NodeJS.ErrnoException | null)?.code;

/** `realRoot` is the repository root (realpathed here again); `absolute` comes from reportedToAbsolute. */
export async function resolveToolPath(realRoot: string, absolute: string): Promise<ReportedPath> {
  const rootReal = await realpath(realRoot);
  let real: string;
  try {
    real = await realpath(absolute);
  } catch (err) {
    const code = errCode(err);
    if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'missing', path: absolute };
    return { kind: 'unresolvable', detail: `${absolute}: ${code ?? (err as Error).message}` };
  }
  const rel = path.relative(rootReal, real);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return { kind: 'outside-root', path: absolute };
  const file = rel.split(path.sep).join('/');
  const walked = await walkRealPath(rootReal, file, 'file');
  if (walked.kind === 'ok') return { kind: 'file', file };
  if (walked.kind === 'missing') return { kind: 'missing', path: absolute };
  return { kind: 'unresolvable', detail: `${absolute}: ${walked.problem} at ${walked.at}` };
}
