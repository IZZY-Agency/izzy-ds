// What the source stage establishes about each Swift file before the tools run (review codex-1, V01). SwiftLint's JSON
// lists violations only: it never says which files it read. Real runs of the pinned 0.65.1 with the kit's argument list
// (evidence/codex-1/V01-swiftlint-probes.txt in the ios-source ledger) show what it does with a named file it can't lint:
// - missing: exit 0, `[]`, nothing on stderr (silent);
// - unreadable (mode 000) or not valid UTF-8: exit 0, `[]`, stderr `Could not read contents of <path>`;
// - empty: exit 0, `[]`, nothing on stderr: linted like any other file (it has nothing a rule could match).
// So a file is given to the tools only once it is a regular file this process could read whole as UTF-8; otherwise its
// unit is `error`. Its identity (device, inode, size, modification and change time) is taken here, before either tool
// runs, and compared again after the SwiftLint chunk that linted it and once more before the units are built (review
// codex-2, W01): a file that changed or vanished in between was not what the tools judged, so it is never `pass`. A
// same-size rewrite within the file system's timestamp granularity is not seen (issue #115).
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { readBytesCapped } from '../../../core/safe-fs.js';

export const MAX_SWIFT_BYTES = 16 * 1024 * 1024;
export const CHANGED_DURING_CHECK = 'changed during the check; run it again';

export interface FileIdentity { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint }

/** The identity of the regular file at `root/file`, or null when there is none (gone, a link, not a file). */
export async function fileIdentity(root: string, file: string): Promise<FileIdentity | null> {
  try {
    const st = await lstat(path.join(root, ...file.split('/')), { bigint: true });
    if (!st.isFile()) return null;
    return { dev: st.dev, ino: st.ino, size: st.size, mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs };
  } catch {
    return null;
  }
}

export function sameIdentity(a: FileIdentity | null, b: FileIdentity | null): boolean {
  return a !== null && b !== null && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

export interface ReadySwift {
  ready: Map<string, FileIdentity>; // in the order given
  refused: Map<string, string>; // file → why it is not checked
}

const codeOf = (err: unknown): string | undefined => (err as NodeJS.ErrnoException | null)?.code;

/** Splits `files` (repo-relative) into those the tools may judge, with their identities, and those they may not. */
export async function readySwiftFiles(root: string, files: readonly string[]): Promise<ReadySwift> {
  const ready = new Map<string, FileIdentity>();
  const refused = new Map<string, string>();
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  for (const file of files) {
    const before = await fileIdentity(root, file);
    if (before === null) {
      refused.set(file, `${file} is gone or is no longer a regular file: it ${CHANGED_DURING_CHECK}`);
      continue;
    }
    let read: { bytes: Uint8Array; tooLarge: boolean };
    try {
      read = await readBytesCapped(root, file, MAX_SWIFT_BYTES);
    } catch (err) {
      const code = codeOf(err);
      refused.set(file, `${file} could not be read (${code ?? (err as Error).message}), so SwiftLint would skip it: make it readable and run the check again`);
      continue;
    }
    if (read.tooLarge) {
      refused.set(file, `${file} is larger than ${MAX_SWIFT_BYTES / (1024 * 1024)} MiB, which izzy-ds does not check`);
      continue;
    }
    try {
      utf8.decode(read.bytes);
    } catch {
      refused.set(file, `${file} is not valid UTF-8, so SwiftLint would skip it: save it as UTF-8 and run the check again`);
      continue;
    }
    if (!sameIdentity(before, await fileIdentity(root, file))) {
      refused.set(file, `${file} ${CHANGED_DURING_CHECK}`);
      continue;
    }
    ready.set(file, before);
  }
  return { ready, refused };
}
