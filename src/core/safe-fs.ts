// Contained, atomic file access (spec §9.6). This is the only module in src/ that may use a node:fs write API
// (test/repo/hygiene.test.ts): every write, read and delete the kit makes in a repo resolves through here to a
// real path inside the root. `rel` is `/`-separated; `..`, `\`, empty segments, `.` segments (only `.` itself
// names the root), absolute paths and symlinks that point outside are refused, and a write or delete never goes
// through a symlink.
//
// A write, in order: (1) the lexical checks on `rel`; (2) `locate`: the real path of the deepest existing ancestor
// must be inside the root; (3) when the destination's directory already exists, the leaf is `lstat`ed and a symlink
// there is refused, before any `mkdir`; (4) `mkdir -p` of the directory, then the directory is re-checked; (5) the
// leaf is `lstat`ed again: a symlink is refused, a regular file's permission bits are kept; (6) a temp file
// `.izzy-tmp-<16 hex>` is opened `wx` in the directory, written and synced; (7) the directory is re-checked;
// (8) the temp file is renamed over the leaf. A delete runs (1), (2), the leaf `lstat` (a symlink is refused), the
// directory re-check and the `unlink`. The directory re-check compares the folder, so a name a volume stores in
// another Unicode form (HFS+ keeps NFD) still counts as the folder that was checked. A read resolves `rel` inside the
// root, refuses anything but a regular file (a FIFO would block the open), opens it no-follow (where the OS has O_NOFOLLOW;
// not Windows) and non-blocking, and checks the descriptor is a regular file too.
// `mkdirSafe` makes one folder level the same way: (1), (2), the leaf `lstat` (a symlink is refused), a non-recursive
// `mkdir`, and the directory re-check (Plan 3 Task 3, round 5); with `place`, under a temp name the caller derives,
// renamed into place once the caller has its identity (rounds 6 and 7; its documented limit is at mkdirSafe).
//
// Threat model. In scope: hostile or mistaken repo *content*, such as committed symlinks, crafted paths and config
// values. Those are refused before any write or `mkdir`: `locate` resolves the deepest existing ancestor and checks
// it is inside the root first. Out of scope: a concurrent process running as the same user that swaps a parent
// directory between a check and its use. Such a process already has the user's privileges. Node has no `*at()` or
// directory-fd APIs, so the re-checks below (after `mkdir`, before `rename`/`unlink`, `O_NOFOLLOW` on reads) only
// narrow that window, on a best-effort basis; they cannot close it.
import { createHash, randomBytes } from 'node:crypto';
import { constants, mkdtempSync, realpathSync, rmSync, type Stats } from 'node:fs';
import * as fsp from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { guardCleanup } from './process-guard.js';

export class UnsafePathError extends Error {
  readonly path: string;
  constructor(path: string, message?: string) {
    super(message ?? `unsafe path: ${JSON.stringify(path)}`);
    this.name = 'UnsafePathError';
    this.path = path;
  }
}

const q = (p: string) => JSON.stringify(p);
const codeOf = (err: unknown): unknown => (err as NodeJS.ErrnoException | null)?.code;
const isMissing = (err: unknown) => codeOf(err) === 'ENOENT' || codeOf(err) === 'ENOTDIR';

// True when `p` is `root` or below it. `path.relative` gives an absolute path across Windows drives.
function isInside(root: string, p: string): boolean {
  const r = path.relative(root, p);
  return r === '' || (r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r));
}

async function lstatOrNull(p: string): Promise<Stats | null> {
  try {
    return await fsp.lstat(p);
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

// `rel` against the real root, lexically, before touching the disk. `rel` is `/`-separated on every host. Refused:
// NUL, absolute paths (POSIX or Windows), a drive prefix, any `\`, an empty segment (a trailing or doubled `/`,
// or `''` itself: `a/` would otherwise name `a`), a `.` segment unless `rel` is `.` itself (`a/.` would also name
// `a`), and any `..` segment, even one that stays inside: `..` would be collapsed here before symlinks resolve, so
// the kit could act on a different file than the OS.
async function lexicalTarget(root: string, rel: string): Promise<{ realRoot: string; target: string }> {
  if (typeof rel !== 'string' || rel.includes('\0')) throw new UnsafePathError(String(rel), `${q(String(rel))} is not a valid path`);
  if (path.isAbsolute(rel) || path.posix.isAbsolute(rel) || path.win32.isAbsolute(rel))
    throw new UnsafePathError(rel, `${q(rel)} is absolute; expected a path relative to the root`);
  if (/^[A-Za-z]:/.test(rel)) throw new UnsafePathError(rel, `${q(rel)} has a drive prefix; expected a path relative to the root`);
  if (rel.includes('\\')) throw new UnsafePathError(rel, `${q(rel)} contains '\\'; expected '/' separators`);
  if (rel.split('/').includes('')) throw new UnsafePathError(rel, `${q(rel)} has an empty segment (a trailing or doubled '/', or nothing at all)`);
  if (rel !== '.' && rel.split('/').includes('.')) throw new UnsafePathError(rel, `${q(rel)} has a '.' segment; only '.' itself names the root`);
  if (rel.split('/').includes('..')) throw new UnsafePathError(rel, `${q(rel)} has a '..' segment`);
  const realRoot = await fsp.realpath(root);
  const target = path.resolve(realRoot, rel);
  if (!isInside(realRoot, target)) throw new UnsafePathError(rel, `${q(rel)} resolves outside the root`);
  return { realRoot, target };
}

// The real path of `target` (lexically inside `realRoot`): the realpath of its deepest existing ancestor with the
// missing tail re-appended, which must still be inside `realRoot`. An entry that exists but can't be resolved
// (a dangling symlink, a loop) is refused: where it would lead can't be checked. Any other entry the lstat finds was
// created after realpath missed it (concurrent writes into one new directory: another write's mkdir landed in
// between), so it's resolved again, up to RESOLVE_ATTEMPTS times in all; an entry that keeps vanishing and
// reappearing is refused.
const RESOLVE_ATTEMPTS = 3;
async function realInside(realRoot: string, target: string, rel: string): Promise<string> {
  const tail: string[] = [];
  let reappeared = 0;
  for (let cur = target; ; ) {
    let real: string;
    try {
      real = await fsp.realpath(cur);
    } catch (err) {
      if (codeOf(err) === 'ELOOP') throw new UnsafePathError(rel, `${q(rel)} passes through a symlink loop`);
      if (!isMissing(err)) throw err;
      const found = await lstatOrNull(cur);
      if (found?.isSymbolicLink()) throw new UnsafePathError(rel, `${q(rel)} passes through a symlink that cannot be resolved`);
      if (found) {
        if (++reappeared >= RESOLVE_ATTEMPTS) throw new UnsafePathError(rel, `${q(rel)} kept changing while it was being resolved`);
        continue; // created since realpath looked: resolve it again
      }
      const parent = path.dirname(cur);
      if (parent === cur) throw err;
      tail.unshift(path.basename(cur));
      cur = parent;
      continue;
    }
    const resolved = path.join(real, ...tail);
    if (!isInside(realRoot, resolved)) throw new UnsafePathError(rel, `${q(rel)} resolves outside the root`);
    return resolved;
  }
}

export async function resolveInside(root: string, rel: string): Promise<string> {
  const { realRoot, target } = await lexicalTarget(root, rel);
  return realInside(realRoot, target, rel);
}

// For writes and deletes: the real, contained parent directory, and the entry in it with its last component
// left unresolved, so a symlink there can be seen (lstat) and refused instead of followed.
async function locate(root: string, rel: string): Promise<{ dir: string; dest: string }> {
  const { realRoot, target } = await lexicalTarget(root, rel);
  if (path.relative(realRoot, target) === '') throw new UnsafePathError(rel, `${q(rel)} names the root itself, not a file in it`);
  const dir = await realInside(realRoot, path.dirname(target), rel);
  return { dir, dest: path.join(dir, path.basename(target)) };
}

// Re-checked after mkdir and again just before the rename or unlink: a parent swapped for a symlink after
// `locate` is refused. The same folder under another spelling of its name is not a swap: HFS+ stores a name
// decomposed (NFD), so a folder this write just created as `Café` resolves to `Cafe` + U+0301 (Plan 3 Task 3).
async function assertDirUnchanged(dir: string, rel: string): Promise<void> {
  const now = await fsp.realpath(dir);
  if (now !== dir && !(await sameFolder(dir, now))) throw new UnsafePathError(rel, `${q(rel)}: its directory now resolves to ${q(now)}`);
}

// True when `dir` (a real path when `locate` found it, plus the folders mkdir made) and `now`, its realpath, are one
// folder: canonically equivalent spellings, every folder on `dir` still a folder and not a symlink, and the same
// directory (device and inode) under both names. A symlink put at `dir`, or on the way to it, is never the same folder.
async function sameFolder(dir: string, now: string): Promise<boolean> {
  if (now.normalize('NFC') !== dir.normalize('NFC')) return false;
  for (let cur = dir; ; cur = path.dirname(cur)) {
    const st = await lstatOrNull(cur);
    if (!st?.isDirectory()) return false; // a symlink, a file, or gone
    if (path.dirname(cur) === cur) break;
  }
  const [a, b] = await Promise.all([fsp.lstat(dir), fsp.lstat(now)]);
  return a.dev === b.dev && a.ino === b.ino;
}

// Only a regular file is read: a FIFO's open would wait for a writer (a hang), and a socket or device isn't file content.
function assertRegularFile(rel: string, st: Stats): void {
  if (st.isFile()) return;
  throw new UnsafePathError(
    rel,
    st.isDirectory() ? `${q(rel)} is a directory, not a regular file` : `${q(rel)} is not a regular file (a FIFO, socket or device)`,
  );
}

// The one read path: `rel` resolved inside the root, checked to be a regular file, then opened read-only, no-follow and
// non-blocking, checked again on the descriptor, and handed to `read`. No-follow rests on O_NOFOLLOW, which Windows
// lacks: there a last-component link swapped in after the resolve is followed, and what still holds is the containment
// of the resolved path and the regular-file checks on the path and on the descriptor.
async function readContained<T>(root: string, rel: string, read: (fh: FileHandle, abs: string) => Promise<T>): Promise<T> {
  const abs = await resolveInside(root, rel);
  assertRegularFile(rel, await fsp.stat(abs));
  // `abs` is fully resolved. O_NOFOLLOW refuses it (ELOOP) if its last component was swapped for a symlink since
  // then (the flag doesn't exist on Windows). O_NONBLOCK keeps the open from waiting on a FIFO swapped in after the
  // check above, which the descriptor's own check then refuses; it changes nothing for a regular file's reads.
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const fh = await fsp.open(abs, flags).catch((err: unknown) => {
    throw codeOf(err) === 'ELOOP' ? new UnsafePathError(rel, `${q(rel)} turned into a symlink while being read`) : err;
  });
  try {
    assertRegularFile(rel, await fh.stat());
    return await read(fh, abs);
  } finally {
    await fh.close();
  }
}

export async function readTextSafe(root: string, rel: string): Promise<string> {
  return readContained(root, rel, (fh) => fh.readFile({ encoding: 'utf8' }));
}

/**
 * The file's text, read through the same contained read as readTextSafe but never past `maxBytes`: at most `maxBytes + 1`
 * bytes are read from the checked descriptor, so a file that grew or was swapped for a huge one since a size check costs
 * at most that much memory. A file longer than the cap gives `{ text: '', tooLarge: true }`.
 */
export async function readTextCapped(root: string, rel: string, maxBytes: number): Promise<{ text: string; tooLarge: boolean }> {
  return readContained(root, rel, async (fh) => {
    const buf = Buffer.alloc(maxBytes + 1);
    const n = await readUpTo(fh, buf);
    return n > maxBytes ? { text: '', tooLarge: true } : { text: buf.toString('utf8', 0, n), tooLarge: false };
  });
}

/**
 * readTextCapped of a file that must be where `rel` says: a link anywhere on the path, the last component too, is
 * UnsafePathError, whatever it leads to (readTextCapped follows one that stays inside the root). ENOENT when there is none.
 * What is read is the file that was looked at: another one opened in its place since is UnsafePathError too.
 */
export async function readTextCappedNoLink(root: string, rel: string, maxBytes: number): Promise<{ text: string; tooLarge: boolean }> {
  let at = await resolveInside(root, '.');
  let seen: Stats | undefined;
  for (const segment of rel.split('/')) {
    at = path.join(at, segment);
    seen = await fsp.lstat(at);
    if (seen.isSymbolicLink()) throw new UnsafePathError(rel, `${q(rel)} passes through a symlink`);
  }
  const swapped = () => new UnsafePathError(rel, `${q(rel)} was replaced while being read`);
  const read = await readTextCappedAt(at, maxBytes, (st) => {
    // the device is left out on Windows, where a path's stat and a descriptor's come from different system calls
    if (st.ino !== seen?.ino || (process.platform !== 'win32' && st.dev !== seen.dev)) throw swapped();
  });
  if (read === null) throw swapped();
  return read;
}

// The one read loop of the two bounded readers (readTextCapped refuses past its cap, readTextHeadSafe keeps the head):
// fills `buf` from the start of the checked descriptor and returns how many bytes it holds, fewer at the file's end.
async function readUpTo(fh: Pick<FileHandle, 'read'>, buf: Uint8Array): Promise<number> {
  let n = 0;
  while (n < buf.length) {
    const { bytesRead } = await fh.read(buf, n, buf.length - n, n);
    if (bytesRead === 0) break;
    n += bytesRead;
  }
  return n;
}

/**
 * At most the first `maxBytes` bytes of the file, as UTF-8 text; a character the limit cuts in two is dropped. Read
 * the way readTextSafe reads (contained, a regular file, no-follow), but never more than that, so a huge file costs
 * nothing.
 */
export async function readTextHeadSafe(root: string, rel: string, maxBytes: number): Promise<string> {
  return readContained(root, rel, async (fh) => {
    // A buffer of the file's size and one byte more, never above the cap (review R13): a small file costs its size, and
    // a file that grew since is cut as at the cap.
    const buf = new Uint8Array(Math.min(maxBytes, (await fh.stat()).size + 1));
    const got = await readUpTo(fh, buf);
    let end = got;
    if (got > 0 && got === buf.length) {
      // back off a multi-byte character the limit cut: continuation bytes are 10xxxxxx
      let lead = end - 1;
      while (lead > 0 && end - lead < 4 && (buf[lead]! & 0xc0) === 0x80) lead--;
      const need = buf[lead]! >= 0xf0 ? 4 : buf[lead]! >= 0xe0 ? 3 : buf[lead]! >= 0xc0 ? 2 : 1;
      if (lead + need > end) end = lead;
    }
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(buf.subarray(0, end)); // a BOM stays, as readFile keeps it
  });
}

/** The file's raw bytes, never decoded: what a digest hashes. */
/**
 * At most `maxBytes` bytes of a contained regular file, read through the one checked descriptor (readContained): the
 * bytes when it holds no more, else `tooLarge` with its size then (never below what was read), having read at most one
 * byte past the cap. No stat of the path comes first, so a file that grows after a size check is never read whole (Codex
 * re-check round 2: CODEOWNERS' size check, sync's drop digests). It reads in 64 KiB pieces, so a large cap holds
 * nothing up front.
 */
export async function readBytesCapped(root: string, rel: string, maxBytes: number): Promise<{ bytes: Uint8Array; tooLarge: boolean; size?: number }> {
  return readContained(root, rel, (fh) => readCappedFrom(fh, maxBytes));
}

/**
 * A per-user record at the absolute path `file` (a repository path only from readTextCappedNoLink, which has looked at every
 * component and checks that the file is the one it saw; any other goes through readContained), opened once,
 * read-only, without following a link and without waiting on a FIFO; its type and then `check` (the caller's owner and
 * mode rules) are judged on that descriptor's own stat, and the same descriptor is read, at most `maxBytes + 1` bytes.
 * null when there is no file. A link in its place is UnsafePathError. On Windows O_NOFOLLOW doesn't exist, so a link
 * there is caught only by the lstat the caller makes first (the folder is the user's own profile; Node has no ACL API).
 */
export async function readTextCappedAt(file: string, maxBytes: number, check: (st: Stats) => void): Promise<{ text: string; tooLarge: boolean } | null> {
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  let fh: FileHandle;
  try {
    fh = await fsp.open(file, flags);
  } catch (err) {
    if (codeOf(err) === 'ENOENT') return null;
    if (codeOf(err) === 'ELOOP') throw new UnsafePathError(file, `${q(file)} is a symbolic link`);
    throw err;
  }
  try {
    const st = await fh.stat();
    assertRegularFile(file, st);
    check(st);
    const buf = Buffer.alloc(maxBytes + 1);
    const n = await readUpTo(fh, buf);
    return n > maxBytes ? { text: '', tooLarge: true } : { text: buf.toString('utf8', 0, n), tooLarge: false };
  } finally {
    await fh.close();
  }
}

// readBytesCapped's read of the checked descriptor.
async function readCappedFrom(fh: FileHandle, maxBytes: number): Promise<{ bytes: Uint8Array; tooLarge: boolean; size?: number }> {
  const piece = Buffer.alloc(Math.min(maxBytes + 1, 64 * 1024));
  const parts: Buffer[] = [];
  let n = 0;
  while (n <= maxBytes) {
    const { bytesRead } = await fh.read(piece, 0, Math.min(piece.length, maxBytes + 1 - n), n);
    if (bytesRead === 0) break;
    parts.push(Buffer.from(piece.subarray(0, bytesRead)));
    n += bytesRead;
  }
  if (n <= maxBytes) return { bytes: new Uint8Array(Buffer.concat(parts, n)), tooLarge: false };
  return { bytes: new Uint8Array(0), tooLarge: true, size: Math.max((await fh.stat()).size, n) };
}

/**
 * readBytesCapped for a digest: the descriptor's size, modification time, change time and inode are taken before and after
 * the read (ctime because a writer can set mtime back, never ctime; review 2 of PR #67, X06),
 * and a file where any of them differs, or whose bytes read aren't its size, changed while it was read: UnsafePathError,
 * never a digest of bytes that may never have been the file's whole content at one moment.
 */
export async function readBytesStable(root: string, rel: string, maxBytes: number): Promise<{ bytes: Uint8Array; tooLarge: boolean }> {
  const { bytes, tooLarge } = await readBytesStableAt(root, rel, maxBytes);
  return { bytes, tooLarge };
}

/** readBytesStable, also giving the resolved path that was opened: what a caller that runs the file must run. */
export async function readBytesStableAt(root: string, rel: string, maxBytes: number): Promise<{ bytes: Uint8Array; tooLarge: boolean; path: string }> {
  return readContained(root, rel, async (fh, abs) => {
    const read = await stableRead(fh, rel, async () => {
      const r = await readCappedFrom(fh, maxBytes);
      return { ...r, count: r.bytes.length };
    });
    return { bytes: read.bytes, tooLarge: read.tooLarge, path: abs };
  });
}

// The check every stable read makes around its read of the checked descriptor: its size, modification time, change time
// and inode before and after (ctime because a writer can set mtime back, never ctime; review 2 of PR #67, X06), and,
// unless the read stopped past its cap, `count` bytes read equal to its size; else the file changed while it was read.
// `read` is given the size the descriptor had before.
async function stableRead<T extends { tooLarge: boolean; count: number }>(fh: FileHandle, rel: string, read: (size: bigint) => Promise<T>): Promise<T> {
  const before = await fh.stat({ bigint: true });
  const r = await read(before.size);
  const after = await fh.stat({ bigint: true });
  const same =
    before.size === after.size &&
    before.mtimeNs === after.mtimeNs &&
    before.ctimeNs === after.ctimeNs &&
    before.ino === after.ino &&
    (r.tooLarge || BigInt(r.count) === after.size);
  if (!same) throw new UnsafePathError(rel, `${q(rel)} changed while it was read`);
  return r;
}

// What digestStable reads at once: the most it holds of a file, whatever the file's size.
const DIGEST_CHUNK = 1024 * 1024;

/**
 * The sha256 (`sha256:<hex>`, the string sha256() gives for the same bytes) of a file of any size up to `maxBytes`,
 * computed as a stream: read through the one checked descriptor (readContained: contained, a regular file, non-blocking,
 * and opened without following a link where the OS has O_NOFOLLOW; on Windows, which lacks it, a last-component link
 * swapped in after the resolve is followed, and the containment and regular-file checks still hold) in pieces of at most 1 MiB, never from one buffer of the file's size, with
 * readBytesStable's check around the read (stableRead), so a file that changed while it was read is UnsafePathError and
 * never a digest. A file whose descriptor is larger than `maxBytes` is `tooLarge` with that size and isn't read at all;
 * one that grows past it during the read stops one byte past it (and changed while it was read). The trust store
 * digests a resolver's executables this way (a detekt-cli JAR is 85 MB, a JDK's lib/modules 134 MB).
 */
export async function digestStable(root: string, rel: string, maxBytes: number): Promise<{ digest: string; size: number; tooLarge: false } | { tooLarge: true; size: number }> {
  return readContained(root, rel, async (fh) => {
    const r = await stableRead(fh, rel, async (size) => {
      if (size > BigInt(maxBytes)) return { tooLarge: true as const, size: Number(size), count: 0 };
      const hash = createHash('sha256');
      const piece = Buffer.alloc(Math.min(maxBytes + 1, DIGEST_CHUNK));
      let n = 0;
      while (n <= maxBytes) {
        const { bytesRead } = await fh.read(piece, 0, Math.min(piece.length, maxBytes + 1 - n), n);
        if (bytesRead === 0) break;
        hash.update(piece.subarray(0, bytesRead));
        n += bytesRead;
      }
      if (n > maxBytes) return { tooLarge: true as const, size: Math.max(Number((await fh.stat({ bigint: true })).size), n), count: n };
      return { tooLarge: false as const, digest: `sha256:${hash.digest('hex')}`, size: n, count: n };
    });
    return r.tooLarge ? { tooLarge: true, size: r.size } : { digest: r.digest, size: r.size, tooLarge: false };
  });
}

export async function readBytesSafe(root: string, rel: string): Promise<Uint8Array> {
  return readContained(root, rel, (fh) => fh.readFile());
}

// A caller-chosen temp name (writeFileSafe's and mkdirSafe's `temp`): one `.izzy-tmp-<16 hex>` segment, as the random
// ones are named, so a debris sweep that derives it can remove exactly it (Plan 3 Task 3, round 7, row 4).
const TEMP_NAME = /^\.izzy-tmp-[0-9a-f]{16}$/;
function assertTempName(rel: string, temp: string): void {
  if (!TEMP_NAME.test(temp)) throw new UnsafePathError(rel, `${q(temp)} isn't a temp name (.izzy-tmp-<16 hex>)`);
}

/**
 * Writes `data` to `rel` (the steps in the header). `opts.temp` names the temp file instead of a random name, so a caller
 * that derives it (Plan 3's apply, from its transaction and the path) can sweep exactly it after a killed run, never a
 * pattern: a regular file already at that name is the caller's own leftover and is removed first; anything else there
 * is refused (round 7, row 4). `opts.mode` gives the file those permission bits, whatever the umask: set on the temp file
 * before it is renamed into place, so no reader ever finds the file with another mode (Plan 3 Task 3, round 15, row 5).
 * `opts.beforeRename` is the caller's last word: it runs once the temp file is complete, with only the directory's own check
 * between it and the rename; when it throws, the temp file is removed, `rel` stays as it is, and the error is the caller's
 * (issue #223: what is there now is no longer what the caller read).
 */
export async function writeFileSafe(root: string, rel: string, data: string | Uint8Array, opts: { temp?: string; mode?: number; beforeRename?: () => Promise<void> } = {}): Promise<void> {
  if (opts.temp !== undefined) assertTempName(rel, opts.temp);
  const { dir, dest } = await locate(root, rel);
  // The leaf before any mkdir: in a directory that already exists, a symlink there is refused before anything is
  // created. (Where the directory doesn't exist yet, this lstat finds nothing.)
  if ((await lstatOrNull(dest))?.isSymbolicLink()) throw new UnsafePathError(rel, `${q(rel)} is a symlink; refusing to write through it`);
  await fsp.mkdir(dir, { recursive: true });
  await assertDirUnchanged(dir, rel);
  const existing = await lstatOrNull(dest);
  if (existing?.isSymbolicLink()) throw new UnsafePathError(rel, `${q(rel)} is a symlink; refusing to write through it`);
  // A replaced file keeps its permission bits, and the temp file never has wider ones, not even briefly; or it gets the
  // bits the caller names (`opts.mode`), on the temp file, before the rename.
  const mode = opts.mode !== undefined ? opts.mode & 0o777 : existing?.isFile() ? existing.mode & 0o777 : 0o666;
  // Named apart from `dest`, so a long destination name can't push it over the file-name length limit.
  const tmp = path.join(dir, opts.temp ?? `.izzy-tmp-${randomBytes(8).toString('hex')}`);
  if (opts.temp !== undefined) {
    const old = await lstatOrNull(tmp);
    if (old?.isFile()) await fsp.unlink(tmp);
    else if (old) throw new UnsafePathError(rel, `${q(rel)}: ${q(opts.temp)} beside it isn't a file izzy-ds left; refusing to write`);
  }
  const fh = await fsp.open(tmp, 'wx', mode); // O_EXCL: never opens an existing file or a planted symlink
  try {
    try {
      await fh.writeFile(data);
      if (opts.mode !== undefined || existing?.isFile()) await fh.chmod(mode); // undoes any umask narrowing
      await fh.sync();
    } finally {
      await fh.close();
    }
    await opts.beforeRename?.();
    await assertDirUnchanged(dir, rel);
    await fsp.rename(tmp, dest); // replaces the entry itself; never follows a symlink at `dest`
  } catch (err) {
    // Every failure or refusal after the temp file exists lands here. Its removal is best effort, by path: if the
    // directory was moved after the temp file opened, the path may no longer reach it, and a `.izzy-tmp-*` file
    // stays behind in the moved directory. Accepted: it stays inside the root (unless the directory itself was
    // moved out of it) and holds nothing but the data this write was given.
    await fsp.unlink(tmp).catch(() => undefined);
    throw err;
  }
}

/** A folder's identity as mkdirSafe returns it: device, inode and birth time (0 where the file system has none). */
export interface FolderIdentity {
  dev: bigint;
  ino: bigint;
  birth: bigint;
}

/**
 * Makes the one folder `rel`, whose parent must already exist, and returns its identity (lstat, bigint: device, inode and
 * birth time): what a caller records before it writes anything into the folder (Plan 3, Task 3, round 5; birth time,
 * round 7: Linux gives a new folder the inode of one just removed, so dev and ino alone can't tell them apart). It runs
 * writeFileSafe's checks for one level:
 * - the path and its parent resolve inside the root (`locate`);
 * - a link at `rel` is refused, never followed;
 * - an entry already there rejects with EEXIST (from mkdir itself, without `place`);
 * - a missing parent rejects with the raw ENOENT error;
 * - the parent is re-checked after the mkdir (`assertDirUnchanged`), so one swapped for a link before that re-check is
 *   refused (best effort against a change made during the run: design §9.6).
 *
 * With `place` (round 6), the folder is made under `place.temp`, a `.izzy-tmp-<16 hex>` name beside it the caller
 * derives (round 7, row 4), handed to `place.placing` with its identity, and only then renamed into place, so it never
 * stands at `rel` before the caller has recorded it: a run stopped before the rename leaves only that empty temp folder.
 * An entry found at `rel` by the last lstat before the rename is never replaced (EEXIST). The known limit (round 7, row
 * 3): Node has no rename that refuses to replace, so an empty folder made at `rel` between that lstat and the rename is
 * replaced by this one. No content is lost that way: the rename fails (ENOTEMPTY, ENOTDIR) over a folder holding
 * anything, a file or a link, and the temp folder is removed. On any failure the temp folder is removed, best effort.
 */
export async function mkdirSafe(root: string, rel: string, place?: { temp: string; placing: (made: FolderIdentity) => Promise<void> }): Promise<FolderIdentity> {
  const { dir, dest } = await locate(root, rel);
  if ((await lstatOrNull(dest))?.isSymbolicLink()) throw new UnsafePathError(rel, `${q(rel)} is a symlink; refusing to make a folder through it`);
  const exists = () => Object.assign(new Error(`EEXIST: file already exists, mkdir '${dest}'`), { code: 'EEXIST', errno: -17, syscall: 'mkdir', path: dest });
  if (place === undefined) {
    await fsp.mkdir(dest);
    await assertDirUnchanged(dir, rel);
    return identityOf(dest, rel);
  }
  assertTempName(rel, place.temp);
  if (await lstatOrNull(dest)) throw exists();
  const tmp = path.join(dir, place.temp);
  await fsp.mkdir(tmp);
  try {
    await assertDirUnchanged(dir, rel);
    const made = await identityOf(tmp, rel);
    await place.placing(made);
    await assertDirUnchanged(dir, rel);
    if (await lstatOrNull(dest)) throw exists();
    await fsp.rename(tmp, dest);
    return made;
  } catch (err) {
    await fsp.rmdir(tmp).catch(() => undefined); // rmdir removes only an empty folder
    throw err;
  }
}
// The identity of the folder just made at `abs`, which must still be a folder.
async function identityOf(abs: string, rel: string): Promise<FolderIdentity> {
  const st = await fsp.lstat(abs, { bigint: true });
  if (!st.isDirectory()) throw new UnsafePathError(rel, `${q(rel)} is no longer the folder just made`);
  return { dev: st.dev, ino: st.ino, birth: st.birthtimeNs };
}

/**
 * Removes the file `rel`; a missing one is no error, a symlink is refused. `opts.beforeUnlink` is writeFileSafe's
 * `beforeRename` for a delete: the caller's last word, after every check of the path and right before the unlink; when it
 * throws, nothing is removed and the error is the caller's. It isn't called when there is nothing to remove. The folder is
 * looked at again once it returns, as writeFileSafe does before its rename: it gave other processes time to swap it. A
 * caller without it gives none away: no extra turn between the folder's check and the unlink. `opts.missing` is called when
 * the file was not there, so nothing was removed.
 */
export async function removeFileSafe(root: string, rel: string, opts: { beforeUnlink?: () => Promise<void>; missing?: () => void } = {}): Promise<void> {
  const { dir, dest } = await locate(root, rel);
  const existing = await lstatOrNull(dest);
  if (!existing) return opts.missing?.();
  if (existing.isSymbolicLink()) throw new UnsafePathError(rel, `${q(rel)} is a symlink; refusing to remove it`);
  await assertDirUnchanged(dir, rel);
  if (opts.beforeUnlink !== undefined) {
    await opts.beforeUnlink();
    await assertDirUnchanged(dir, rel);
  }
  try {
    await fsp.unlink(dest);
  } catch (err) {
    if (codeOf(err) !== 'ENOENT') throw err;
    opts.missing?.();
  }
}

/**
 * Removes the folder `rel` and everything in it (a run's own scratch folder, e.g. the web rendered stage's
 * `.izzy-ds/cache/web/runs/<id>`). Its parent is resolved and contained as for a write; the folder itself is never a
 * link (refused, as is a file, the root and an empty path); a missing one is no error. Node's recursive rm removes a
 * link inside the tree, never what it points at, as apply.ts's staging removal relies on.
 */
export async function removeTreeSafe(root: string, rel: string): Promise<void> {
  if (rel === '') throw new UnsafePathError(rel, 'an empty path names the root itself, not a folder in it');
  const { dir, dest } = await locate(root, rel);
  const existing = await lstatOrNull(dest);
  if (!existing) return;
  if (existing.isSymbolicLink()) throw new UnsafePathError(rel, `${q(rel)} is a symlink; refusing to remove it`);
  if (!existing.isDirectory()) throw new UnsafePathError(rel, `${q(rel)} is not a folder`);
  await assertDirUnchanged(dir, rel);
  await fsp.rm(dest, { recursive: true, force: true });
}

/**
 * True when the folder `dir` is `root` or lies below it, by identity (device and inode) of `dir` and each of its
 * ancestors: one folder can have two spellings that realpath keeps apart, in a case-insensitive directory on Linux for
 * one. Both are real paths. An inode of 0 identifies nothing: some file systems report it for every folder.
 */
export async function holdsFolder(
  root: string,
  dir: string,
  statOf: (p: string) => Promise<{ dev: bigint; ino: bigint }> = (p) => fsp.stat(p, { bigint: true }),
): Promise<boolean> {
  const own = await statOf(root);
  if (own.ino === 0n) return false;
  for (let cur = dir; ; cur = path.dirname(cur)) {
    const st = await statOf(cur);
    if (st.dev === own.dev && st.ino === own.ino) return true;
    if (path.dirname(cur) === cur) return false;
  }
}

/**
 * A new, empty folder of this process's own in the system temp folder, for what a run that writes nothing into the
 * project at `root` has to hand a tool as files (issue #172). `dir` is its real path, a root for the functions above.
 * Refused, with nothing created, when the temp folder really is the project or lies inside it: by its path, through a
 * link, or under another spelling (holdsFolder). `remove` deletes it with everything in it, in a `finally`; it never throws, so a clean-up never replaces what the
 * run found. A stop signal removes it too (guardCleanup).
 */
export async function makeScratchDir(prefix: string, root: string): Promise<{ dir: string; remove: () => Promise<void> }> {
  const [parent, project] = await Promise.all([fsp.realpath(tmpdir()), fsp.realpath(root)]);
  if (isInside(project, parent) || (await holdsFolder(project, parent))) {
    throw new UnsafePathError(parent, 'the system temp folder is inside the project, and this run writes nothing there; set TMPDIR (TEMP on Windows) to a folder outside the project');
  }
  const dir = mkdtempSync(path.join(parent, prefix)); // sync: no signal comes between the folder and its guard
  const release = guardCleanup(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  // retried: a tool stopped for its time limit may still be writing its last file
  const remove = () => fsp.rm(dir, { recursive: true, force: true, maxRetries: 5 }).then(release, () => undefined);
  return { dir, remove };
}

// Sync counterpart of `realInside` for toRepoPath, without the containment check: realpath of the deepest existing
// ancestor of `p`, with the missing tail re-appended. Uses the native realpath, like fs.promises.realpath does.
// When nothing exists, not even the filesystem root (a missing Windows drive), the path stays lexical.
function realOrTail(p: string, abs: string): string {
  const tail: string[] = [];
  for (let cur = path.resolve(p); ; ) {
    try {
      return path.join(realpathSync.native(cur), ...tail);
    } catch (err) {
      if (codeOf(err) === 'ELOOP') throw new UnsafePathError(abs, `${q(abs)} passes through a symlink loop`);
      if (!isMissing(err)) throw err;
      const parent = path.dirname(cur);
      if (parent === cur) return path.join(cur, ...tail);
      tail.unshift(path.basename(cur));
      cur = parent;
    }
  }
}

// `pathImpl` is `path.PlatformPath` in the plan; @types/node 26 has no such interface (`path.win32` and
// `path.posix` are typed as the `path` namespace itself), so the type is spelled `typeof path`.
export function toRepoPath(root: string, abs: string, pathImpl: typeof path = path): string {
  const [from, to] = pathImpl === path ? [realOrTail(root, abs), realOrTail(abs, abs)] : [root, abs];
  const rel = pathImpl.relative(from, to).split(pathImpl.sep).join('/');
  if (!isRepoPath(rel)) throw new UnsafePathError(abs, `${q(abs)} is not a repo-relative POSIX path under ${q(root)}`);
  return rel;
}

// Repo-relative POSIX: the only path form stored in findings, baselines, journals and reports.
export function isRepoPath(p: string): boolean {
  if (typeof p !== 'string' || p === '') return false;
  if (path.posix.isAbsolute(p) || path.win32.isAbsolute(p)) return false;
  if (/^[A-Za-z]:/.test(p)) return false; // Windows drive-relative (`C:a`) resolves against that drive's cwd
  if (p.includes('\\') || /[\u0000-\u001f\u007f]/.test(p)) return false;
  return p.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

export function sha256(data: string | Uint8Array): string {
  return `sha256:${createHash('sha256').update(data).digest('hex')}`;
}
