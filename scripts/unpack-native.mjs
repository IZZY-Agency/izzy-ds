// Unpacks the native jobs' archives into native-dist/ for the release workflow's pack job (review 1 of PR #80, L04):
//
//   node scripts/unpack-native.mjs <staging folder> [platform ...]
//
// The platforms are those whose native jobs the release waits for. The staging folder holds what the pack job
// downloaded, by a pattern that finds nothing without failing: it must hold exactly one `native-<platform>.tar` for each
// platform named, and nothing else (review 1 of PR #184). With no platform named it must hold nothing, or not exist:
// exit 0, nothing written. This script reads each archive itself, never through `tar`,
// and accepts only what the native-job contract produces: POSIX ustar headers (magic `ustar\0`, version `00`, with
// prefix + name; `tar --format=ustar`), each member a regular file or a folder at a path under
// native-dist/<platform>/, where <platform> comes from the archive's own name. It refuses, naming the archive and the
// member: an absolute path, an empty, `.` or `..` part, a `\`, a path outside its platform's folder (another
// platform's included), a symbolic or hard link, any other member type, a duplicate path or two that differ only by case, a file over 64 MiB (the
// most the trust snapshot digests), a truncated archive (both end-of-archive blocks are required), nonzero padding, data after the end blocks, a bad header checksum,
// and every header form it does not read: a pax extended header (`x`, `g`), GNU's header form and its long names
// (`L`, `K`) and other extensions, a v7 header with no magic, and a base-256 number. A name longer than ustar's
// prefix (155 bytes) + name (100 bytes) split therefore can't be shipped; the native-job contract says so.
// Every archive is checked whole before anything is written; then it writes into a fresh native-dist/ (one already
// there is refused), creating each file exclusively, with mode 0755 when the archive gives it any execute bit, else
// 0644. Plain ESM on Node's own modules; it works from any folder (the repository root is the folder above this
// script) and writes only native-dist/ there.
import { closeSync, constants, chmodSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, writeSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NATIVE_DIR = 'native-dist';
const ARCHIVE = /^native-([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\.tar$/;
const archiveOf = (platform) => `native-${platform}.tar`;
const MAX_MEMBER = 64 * 1024 * 1024;
const BLOCK = 512;
const PIECE = 1024 * 1024;
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const utf8 = new TextDecoder('utf-8', { fatal: true });

class Refusal extends Error {}

function fail(lines) {
  for (const line of lines) process.stderr.write(`unpack-native: ${line}\n`);
  process.exit(1);
}

/** Reads exactly `length` bytes at `position` of `fd`, or fewer when the file ends first. */
function readAt(fd, length, position) {
  const buf = Buffer.alloc(length);
  let got = 0;
  while (got < length) {
    const n = readSync(fd, buf, got, length - got, position + got);
    if (n === 0) break;
    got += n;
  }
  return buf.subarray(0, got);
}

/** A NUL-terminated text field, decoded as UTF-8. */
function text(h, at, len, where) {
  const field = h.subarray(at, at + len);
  const end = field.indexOf(0);
  try {
    return utf8.decode(end === -1 ? field : field.subarray(0, end));
  } catch {
    throw new Refusal(`${where}: a header field is not UTF-8`);
  }
}

/** An octal number field; a base-256 number (high bit set) is a header form this script does not read. */
function octal(h, at, len, where) {
  if (h[at] & 0x80) throw new Refusal(`${where}: a base-256 number, a header form this unpacker does not read`);
  const raw = h.subarray(at, at + len).toString('latin1').replace(/[\0 ]+$/, '').replace(/^ +/, '');
  if (!/^[0-7]+$/.test(raw)) throw new Refusal(`${where}: a header field is not an octal number`);
  return Number.parseInt(raw, 8);
}

/** Why `rel` is not a path the kit accepts (src/core/safe-fs.ts's relative-path rules), or undefined. */
function pathProblem(rel) {
  if (rel.includes('\0')) return 'contains NUL';
  if (path.posix.isAbsolute(rel) || path.win32.isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) return 'is absolute';
  if (rel.includes('\\')) return "contains '\\'";
  const parts = rel.split('/');
  if (parts.includes('')) return 'has an empty part';
  if (parts.includes('.') || parts.includes('..')) return "has a '.' or '..' part";
  return undefined;
}

const TYPE_NAMES = { 1: 'a hard link', 2: 'a symbolic link', 3: 'a character device', 4: 'a block device', 6: 'a FIFO', 7: 'a contiguous file' };

/** Every member of the archive at `file` (opened as `fd`), checked; nothing is written. */
function scan(name, platform, fd) {
  const st = fstatSync(fd);
  if (!st.isFile()) throw new Refusal(`${name} is not a regular file`);
  const base = `${NATIVE_DIR}/${platform}`;
  const members = [];
  const seen = new Set();
  const folded = new Map(); // the package is installed on macOS and Windows, whose volumes usually ignore case
  let at = 0;
  for (;;) {
    const h = readAt(fd, BLOCK, at);
    if (h.length < BLOCK) throw new Refusal(`${name} is truncated: it ends without its end-of-archive blocks`);
    if (h.every((b) => b === 0)) {
      // the end: two full zero blocks, and everything after them zero too
      const second = readAt(fd, BLOCK, at + BLOCK);
      if (second.length < BLOCK || !second.every((b) => b === 0)) throw new Refusal(`${name} is truncated: it ends without its second end-of-archive block`);
      for (let pos = at; pos < st.size; pos += PIECE) {
        const rest = readAt(fd, Math.min(PIECE, st.size - pos), pos);
        if (!rest.every((b) => b === 0)) throw new Refusal(`${name} has data after its end-of-archive blocks`);
      }
      return members;
    }
    const raw = text(h, 0, 100, `${name}, the header at byte ${at}`);
    const where = `${name}: member ${JSON.stringify(raw)}`;
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i];
    if (octal(h, 148, 8, where) !== sum) throw new Refusal(`${where}: its header checksum does not match`);
    const magic = h.subarray(257, 265).toString('latin1');
    if (magic === 'ustar  \0') throw new Refusal(`${where}: GNU's header form, which this unpacker does not read (create archives with tar --format=ustar)`);
    if (magic !== 'ustar\u000000') throw new Refusal(`${where}: not a POSIX ustar header (create archives with tar --format=ustar)`);
    const type = String.fromCharCode(h[156]);
    if (type === 'x' || type === 'g') throw new Refusal(`${where}: a pax extended header, which this unpacker does not read (create archives with tar --format=ustar)`);
    const prefix = text(h, 345, 155, where);
    const full = prefix === '' ? raw : `${prefix}/${raw}`;
    const label = `${name}: member ${JSON.stringify(full)}`;
    const kind = type === '0' || type === '\0' ? 'file' : type === '5' ? 'dir' : undefined;
    if (kind === undefined) throw new Refusal(`${label} is ${TYPE_NAMES[type] ?? `of type ${JSON.stringify(type)}`}; only regular files and folders are unpacked`);
    const rel = kind === 'dir' && full.endsWith('/') ? full.slice(0, -1) : full;
    const problem = pathProblem(rel);
    if (problem !== undefined) throw new Refusal(`${label} ${problem}`);
    if (rel !== base && !rel.startsWith(`${base}/`)) throw new Refusal(`${label} is not under ${base}/, the folder ${name} may fill`);
    if (rel === base && kind !== 'dir') throw new Refusal(`${label} is not a folder`);
    if (seen.has(rel)) throw new Refusal(`${label} is a duplicate path`);
    seen.add(rel);
    const fold = rel.normalize('NFC').toLowerCase();
    const twin = folded.get(fold);
    if (twin !== undefined) throw new Refusal(`${label} differs from ${JSON.stringify(twin)} only by case, so they collide on macOS and Windows`);
    folded.set(fold, rel);
    const size = octal(h, 124, 12, label);
    if (kind === 'dir' && size !== 0) throw new Refusal(`${label} is a folder with data`);
    if (size > MAX_MEMBER) throw new Refusal(`${label} is larger than ${MAX_MEMBER} bytes, the most the kit's trust snapshot digests`);
    const data = at + BLOCK;
    const next = data + Math.ceil(size / BLOCK) * BLOCK;
    if (next > st.size) throw new Refusal(`${label} is truncated: ${name} ends inside its data`);
    if (next > data + size && !readAt(fd, next - data - size, data + size).every((b) => b === 0)) throw new Refusal(`${label} has nonzero bytes in its padding`);
    members.push({ rel, kind, executable: (octal(h, 100, 8, label) & 0o111) !== 0, data, size });
    at = next;
  }
}

/** Writes the checked members of one archive into native-dist/ (fresh: made by this run). */
function extract(fd, members) {
  for (const m of members) {
    const target = path.join(ROOT, ...m.rel.split('/'));
    if (m.kind === 'dir') {
      mkdirSync(target, { recursive: true, mode: 0o755 });
      continue;
    }
    mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
    const mode = m.executable ? 0o755 : 0o644;
    const out = openSync(target, 'wx', mode);
    try {
      for (let done = 0; done < m.size; ) {
        const piece = readAt(fd, Math.min(PIECE, m.size - done), m.data + done);
        if (piece.length === 0) throw new Refusal(`${m.rel} ended early while it was written`);
        for (let off = 0; off < piece.length; ) off += writeSync(out, piece, off, piece.length - off);
        done += piece.length;
      }
    } finally {
      closeSync(out);
    }
    chmodSync(target, mode);
  }
}

function main() {
  const [folder, ...platforms] = process.argv.slice(2);
  // an option is no folder: taken for one that does not exist, it would exit 0 having unpacked nothing
  if (folder === undefined || folder === '' || folder.startsWith('-') || new Set(platforms).size !== platforms.length || !platforms.every((p) => ARCHIVE.exec(archiveOf(p))?.[1] === p)) {
    fail(['usage: node scripts/unpack-native.mjs <staging folder> [platform ...], each platform named once']);
  }
  const staging = path.resolve(folder);
  let names;
  try {
    names = readdirSync(staging).sort();
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    names = [];
  }
  for (const name of names) if (!ARCHIVE.test(name)) throw new Refusal(`${name} in the staging folder is not a native-<platform>.tar archive`);
  const expected = platforms.map(archiveOf);
  const wrong = [
    ...expected.filter((name) => !names.includes(name)).map((name) => `${name} is missing from the staging folder`),
    ...names.filter((name) => !expected.includes(name)).map((name) => `${name} is not expected; the platforms named are: ${platforms.join(', ') || 'none'}`),
  ];
  if (wrong.length > 0) throw new Refusal(wrong.join('; '));
  if (names.length === 0) {
    process.stdout.write('unpack-native: no platform expected and no native archive; native-dist/ is not made\n');
    return;
  }
  const archives = [];
  try {
    for (const name of names) {
      const platform = ARCHIVE.exec(name)[1];
      if (lstatSync(path.join(staging, name)).isSymbolicLink()) throw new Refusal(`${name} is a link`);
      const fd = openSync(path.join(staging, name), OPEN_FLAGS);
      archives.push({ name, fd, members: [] });
      archives.at(-1).members = scan(name, platform, fd);
    }
    const nativeAbs = path.join(ROOT, NATIVE_DIR);
    try {
      lstatSync(nativeAbs);
      throw new Refusal(`${NATIVE_DIR}/ already exists; this script unpacks only into a fresh one`);
    } catch (e) {
      if (e instanceof Refusal || e.code !== 'ENOENT') throw e;
    }
    mkdirSync(nativeAbs, { mode: 0o755 });
    for (const a of archives) extract(a.fd, a.members);
  } finally {
    for (const a of archives) closeSync(a.fd);
  }
  const count = archives.reduce((n, a) => n + a.members.filter((m) => m.kind === 'file').length, 0);
  process.stdout.write(`unpack-native: unpacked ${count} file(s) from ${archives.length} archive(s) into ${NATIVE_DIR}/\n`);
}

try {
  main();
} catch (e) {
  if (e instanceof Refusal) fail([e.message]);
  throw e;
}
