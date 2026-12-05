// Writes native-dist/manifest.json, the native manifest the kit verifies its native files against (Plan 0's
// NativeManifest, read by src/core/native.ts and the trust snapshot): { "version": 1, "files": { "native-dist/<rel>":
// "sha256:<hex>" } }, keys sorted, one entry for every file under native-dist/ except the manifest itself. With no
// native file yet (0.1) it writes { "version": 1, "files": {} }.
//
//   node scripts/write-native-manifest.mjs          write the manifest
//   node scripts/write-native-manifest.mjs --check  exit 1, naming each mismatch, unless the manifest on disk is exact
//
// Plan 3 Task 20 creates it; the release workflow's pack job runs it after unpacking the native artifacts. Plans 5-6
// modify it, never replace it. Plain ESM on Node's own modules. It works from any folder: the repository root is the
// folder above this script, and it writes only there: native-dist/ (the folder, then the manifest) and its temp file.
//
// It accepts only what the kit accepts (review 1 of PR #80): a link anywhere under native-dist/, or native-dist/ itself
// as a link, is refused, as the kit's reader refuses links; a path the reader refuses (src/core/safe-fs.ts's rules for
// a relative path: no NUL, no absolute path or drive prefix, no `\`, no empty, `.` or `..` segment) is refused, naming
// it; a file over MAX_NATIVE_FILE, the most the trust snapshot digests (MAX_DIGESTED_FILE, src/lifecycle/trust/store.ts),
// is refused. test/repo/release-manifest.test.ts runs the kit's reader over both sides, so the two can't drift. Each
// file is hashed from one descriptor opened without following a link, checked as a regular file on that descriptor,
// read in fixed-size pieces, and refused when its identity, size or times changed while it was read. The temp manifest
// is staged at the repository root (`.native-manifest.<pid>.<hex>.tmp`, outside native-dist/ and outside package.json's
// `files`), renamed into place, and removed when anything fails; a leftover from a killed run is never hashed.
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NATIVE_DIR = 'native-dist';
const MANIFEST_REL = `${NATIVE_DIR}/manifest.json`;
const MAX_NATIVE_FILE = 64 * 1024 * 1024;
const MAX_MANIFEST = 16 * 1024 * 1024;
const PIECE = 1024 * 1024;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
// O_NOFOLLOW and O_NONBLOCK where the platform has them: a link swapped in is refused, a FIFO never blocks the open.
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

class Refusal extends Error {}

function fail(lines) {
  for (const line of lines) process.stderr.write(`${line}\n`);
  process.exit(1);
}

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--check'))
  fail([`usage: node scripts/write-native-manifest.mjs [--check] (got ${JSON.stringify(args)})`]);
const check = args[0] === '--check';
const label = check ? 'write-native-manifest --check' : 'write-native-manifest';

const abs = (rel) => path.join(ROOT, ...rel.split('/'));

/** lstat (bigint), or undefined when nothing is there. */
function lstatOrNone(file) {
  try {
    return lstatSync(file, { bigint: true });
  } catch (e) {
    if (e.code === 'ENOENT') return undefined;
    throw e;
  }
}

/** Why the kit's reader would refuse `rel` (lexicalTarget in src/core/safe-fs.ts), or undefined when it accepts it. */
function pathProblem(rel) {
  if (rel.includes('\0')) return 'contains NUL';
  if (path.posix.isAbsolute(rel) || path.win32.isAbsolute(rel)) return 'is absolute';
  if (/^[A-Za-z]:/.test(rel)) return 'has a drive prefix';
  if (rel.includes('\\')) return "contains '\\', which the kit's reader refuses";
  const parts = rel.split('/');
  if (parts.includes('')) return 'has an empty segment';
  if (parts.includes('.') || parts.includes('..')) return "has a '.' or '..' segment";
  return undefined;
}

/** Every regular file under native-dist/ (the manifest aside), sorted, with its lstat, and every refusal. */
function walk() {
  const files = [];
  const refused = [];
  const top = lstatOrNone(abs(NATIVE_DIR));
  if (top === undefined) return { files, refused, exists: false };
  if (!top.isDirectory()) return { files, refused: [`${NATIVE_DIR} is not a real folder (a link or a file)`], exists: true };
  const visit = (rel) => {
    for (const name of readdirSync(abs(rel)).sort()) {
      const childRel = `${rel}/${name}`;
      const problem = pathProblem(childRel);
      if (problem !== undefined) {
        refused.push(`${childRel} ${problem}`);
        continue;
      }
      const st = lstatSync(abs(childRel), { bigint: true });
      if (st.isSymbolicLink()) refused.push(`${childRel} is a link`);
      else if (st.isDirectory()) visit(childRel);
      else if (!st.isFile()) refused.push(`${childRel} is not a regular file`);
      else if (childRel !== MANIFEST_REL) files.push({ rel: childRel, st });
    }
  };
  visit(NATIVE_DIR);
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return { files, refused, exists: true };
}

/** Reads the open regular file `fd` in pieces, handing each to `take`; refuses past `max` bytes. Returns the byte count. */
function readPieces(fd, rel, max, take) {
  const buf = Buffer.alloc(PIECE);
  let total = 0;
  for (;;) {
    const n = readSync(fd, buf, 0, PIECE, null);
    if (n === 0) return total;
    total += n;
    if (total > max) throw new Refusal(`${rel} is larger than ${max} bytes`);
    take(buf.subarray(0, n));
  }
}

/** Opens `rel` without following a link and checks it is a regular file, `seen` when given, on that descriptor. */
function openRegular(rel, seen) {
  let fd;
  try {
    fd = openSync(abs(rel), OPEN_FLAGS);
  } catch (e) {
    throw new Refusal(`${rel} cannot be opened (${e.code ?? e.message})`);
  }
  const st = fstatSync(fd, { bigint: true });
  if (!st.isFile()) {
    closeSync(fd);
    throw new Refusal(`${rel} is not a regular file`);
  }
  if (seen !== undefined && (st.dev !== seen.dev || st.ino !== seen.ino)) {
    closeSync(fd);
    throw new Refusal(`${rel} changed while it was read`);
  }
  return { fd, st };
}

const unchanged = (a, b, size) => a.dev === b.dev && a.ino === b.ino && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && b.size === BigInt(size);

/** The sha256 digest of the native file `rel`, hashed from one descriptor. */
function digestOf(rel, seen) {
  const { fd, st } = openRegular(rel, seen);
  try {
    if (st.size > BigInt(MAX_NATIVE_FILE))
      throw new Refusal(`${rel} is larger than ${MAX_NATIVE_FILE} bytes, the most the kit's trust snapshot digests`);
    const hash = createHash('sha256');
    const size = readPieces(fd, rel, MAX_NATIVE_FILE, (piece) => hash.update(piece));
    if (!unchanged(st, fstatSync(fd, { bigint: true }), size)) throw new Refusal(`${rel} changed while it was read`);
    return `sha256:${hash.digest('hex')}`;
  } finally {
    closeSync(fd);
  }
}

/** The manifest's text, from one read of one descriptor, or undefined when there is none. */
function readManifest() {
  if (lstatOrNone(abs(MANIFEST_REL)) === undefined) return undefined;
  const { fd, st } = openRegular(MANIFEST_REL);
  try {
    const pieces = [];
    const size = readPieces(fd, MANIFEST_REL, MAX_MANIFEST, (piece) => pieces.push(Buffer.from(piece)));
    if (!unchanged(st, fstatSync(fd, { bigint: true }), size)) throw new Refusal(`${MANIFEST_REL} changed while it was read`);
    return Buffer.concat(pieces).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

/** The manifest's entries, or why it is not a manifest the kit's reader accepts (its schema in src/core/native.ts). */
function parseManifest(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { problem: 'it is not JSON' };
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return { problem: 'it is not a JSON object' };
  if (data.version !== 1) return { problem: `its version is ${JSON.stringify(data.version) ?? 'missing'}, not 1` };
  const files = data.files;
  if (files === null || typeof files !== 'object' || Array.isArray(files)) return { problem: '"files" is not an object' };
  for (const [key, value] of Object.entries(files))
    if (typeof value !== 'string' || !DIGEST.test(value)) return { problem: `the entry ${JSON.stringify(key)} is not a sha256 digest` };
  return { files };
}

function writeManifest(text, exists) {
  if (!exists) mkdirSync(abs(NATIVE_DIR));
  const existing = lstatOrNone(abs(MANIFEST_REL));
  if (existing !== undefined && !existing.isFile()) throw new Refusal(`${MANIFEST_REL} is not a regular file`);
  // the temp file at the root, outside native-dist/, then a rename: a reader never sees half a manifest
  const temp = path.join(ROOT, `.native-manifest.${process.pid}.${randomBytes(8).toString('hex')}.tmp`);
  try {
    writeFileSync(temp, text, { flag: 'wx' });
    renameSync(temp, abs(MANIFEST_REL));
  } catch (e) {
    try {
      unlinkSync(temp);
    } catch {
      // nothing was created, or it is already gone
    }
    throw new Refusal(`${MANIFEST_REL} cannot be written (${e.code ?? e.message})`);
  }
}

function main() {
  const { files, refused, exists } = walk();
  if (refused.length > 0) fail(refused.map((r) => `${label}: ${r}`));
  const expected = {};
  for (const { rel, st } of files) expected[rel] = digestOf(rel, st);
  const text = `${JSON.stringify({ version: 1, files: expected }, null, 2)}\n`;

  if (!check) {
    writeManifest(text, exists);
    process.stdout.write(`wrote ${MANIFEST_REL} (${files.length} native file(s))\n`);
    return;
  }
  const onDisk = readManifest();
  if (onDisk === undefined) fail([`${label}: ${MANIFEST_REL} is missing`]);
  const parsed = parseManifest(onDisk);
  if (parsed.problem !== undefined) fail([`${label}: ${MANIFEST_REL} is not a valid manifest: ${parsed.problem}`]);
  const listed = parsed.files;
  const problems = [];
  for (const rel of Object.keys(expected)) {
    if (!Object.hasOwn(listed, rel)) problems.push(`${rel}: on disk but not in ${MANIFEST_REL}`);
    else if (listed[rel] !== expected[rel]) problems.push(`${rel}: its digest is ${expected[rel]}, ${MANIFEST_REL} says ${listed[rel]}`);
  }
  for (const rel of Object.keys(listed).sort()) if (!Object.hasOwn(expected, rel)) problems.push(`${rel}: in ${MANIFEST_REL} but not on disk`);
  if (problems.length === 0 && onDisk !== text) problems.push(`${MANIFEST_REL}: not in the form this script writes (key order or layout)`);
  if (problems.length > 0) fail(problems.map((p) => `${label}: ${p}`));
  process.stdout.write(`${MANIFEST_REL} matches the ${files.length} native file(s)\n`);
}

try {
  main();
} catch (e) {
  if (e instanceof Refusal) fail([`${label}: ${e.message}`]);
  throw e;
}
