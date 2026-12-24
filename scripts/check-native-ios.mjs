// Checks native-dist/ios/ against this checkout, on any system: the work of `scripts/build-native-ios.sh --check`, which
// runs it with the repository's root as its argument and, on stdin, the files a build copies (each as two NUL-ended
// fields: the path in the repository, the path under native-dist/ios/). Never run it by itself: the script proves which
// repository it is in, and that no link stands on the way.
//
// The folder must hold exactly the checker and those files, each copied file with the checkout's own bytes. The checker
// can't be compared with anything here, nor run on Linux, so its headers are read: executable, exactly the arm64 and
// x86_64 architectures, a program for each, apart from each other, and a whole signature container in the arm64 half (macOS
// refuses to run it unsigned).
// That the signature holds and that both halves run is for the release's native-ios job, on a Mac.
// It writes nothing; every problem is a line on stderr, and any problem ends it with 1.
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const NAME = 'build-native-ios';
const OUT = 'native-dist/ios';
const CHECKER = 'izzy-ds-swift-check';
// unpack-native.mjs's limit for one file of a payload: nothing larger ships, so nothing larger is read
const MAX_MEMBER = 64 * 1024 * 1024;

/** Every path under `dir` that is not a folder, as sorted POSIX paths relative to it; a link is one, never followed. */
function filesUnder(dir, rel = '') {
  return readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const p = rel === '' ? e.name : `${rel}/${e.name}`;
    return e.isDirectory() ? filesUnder(dir, p) : [p];
  }).sort();
}

// <mach-o/fat.h>, big-endian: the magic, the number of architectures, then for each its CPU type and subtype, and the
// offset, size and alignment of its half. <mach/machine.h> names the types; the subtype's top byte holds flags.
const FAT_MAGIC = 0xcafebabe;
const FAT_ARCH_SIZE = 20;
const ARCHS = { arm64: { cpu: 0x0100000c, sub: 0 }, x86_64: { cpu: 0x01000007, sub: 3 } };
const archName = (cpu, sub) => Object.keys(ARCHS).find((n) => ARCHS[n].cpu === cpu && ARCHS[n].sub === (sub & 0xffffff)) ?? `CPU type ${cpu}/${sub & 0xffffff}`;
// <mach-o/loader.h>, little-endian on both architectures
const MH_MAGIC_64 = 0xfeedfacf;
const MH_EXECUTE = 2;
const HEADER_SIZE = 32;
const LC_CODE_SIGNATURE = 0x1d;
// <kern/cs_blobs.h>, big-endian: the container is its magic, its length and the number of its parts, then an index of a
// type and an offset for each; a part begins with a magic and its length
const CSMAGIC_EMBEDDED_SIGNATURE = 0xfade0cc0;
const SUPERBLOB_SIZE = 12;
const BLOB_INDEX_SIZE = 8;
const BLOB_HEADER_SIZE = 8;

/**
 * Whether `block`, what a signature command names, is a whole signature container: its own length inside the block, and
 * an index of at least one part, each part after the index and inside that length.
 */
function isSignature(block) {
  if (block.length < SUPERBLOB_SIZE || block.readUInt32BE(0) !== CSMAGIC_EMBEDDED_SIGNATURE) return false;
  const length = block.readUInt32BE(4);
  const count = block.readUInt32BE(8);
  const start = SUPERBLOB_SIZE + count * BLOB_INDEX_SIZE;
  if (length > block.length || count === 0 || start > length) return false;
  for (let i = 0; i < count; i++) {
    const at = block.readUInt32BE(SUPERBLOB_SIZE + i * BLOB_INDEX_SIZE + 4);
    if (at < start || at + BLOB_HEADER_SIZE > length) return false;
    const size = block.readUInt32BE(at + 4);
    if (size < BLOB_HEADER_SIZE || at + size > length) return false;
  }
  return true;
}

/** Whether `half`, one architecture's Mach-O file, names a signature block that is whole and inside it. */
function hasSignature(half) {
  const commands = half.readUInt32LE(16);
  const end = HEADER_SIZE + half.readUInt32LE(20); // sizeofcmds: the commands stop there, whatever their number says
  if (end > half.length) return false;
  let at = HEADER_SIZE;
  let signed = false;
  // every declared command is walked, also past the signature's: each must be there, and together they are sizeofcmds
  for (let i = 0; i < commands; i++) {
    if (at + 8 > end) return false;
    const size = half.readUInt32LE(at + 4);
    if (size < 8 || at + size > end) return false;
    if (half.readUInt32LE(at) === LC_CODE_SIGNATURE) {
      if (size < 16) return false;
      const offset = half.readUInt32LE(at + 8);
      const length = half.readUInt32LE(at + 12);
      if (offset < end || offset + length > half.length || !isSignature(half.subarray(offset, offset + length))) return false;
      signed = true;
    }
    at += size;
  }
  return signed && at === end;
}

/** What is wrong with the checker's own headers. */
function machOProblems(name, bytes) {
  if (bytes.length < 8 || bytes.readUInt32BE(0) !== FAT_MAGIC) return [`${name} is not a universal Mach-O file`];
  const count = bytes.readUInt32BE(4);
  const wanted = Object.keys(ARCHS);
  if (count !== wanted.length) return [`${name} holds ${count} architectures, not exactly arm64 and x86_64`];
  const tableEnd = 8 + count * FAT_ARCH_SIZE;
  if (tableEnd > bytes.length) return [`${name} is not a universal Mach-O file`];
  const halves = Array.from({ length: count }, (_, i) => {
    const [cpu, sub, offset, size, align] = [0, 4, 8, 12, 16].map((k) => bytes.readUInt32BE(8 + i * FAT_ARCH_SIZE + k));
    return { arch: archName(cpu, sub), offset, size, align };
  });
  const held = halves.map((h) => h.arch).sort();
  if (held.join() !== wanted.join()) return [`${name} holds ${held.join(' and ')}, not exactly arm64 and x86_64`];
  const misplaced = halves.flatMap(({ arch, offset, size, align }) => [
    ...(offset < tableEnd ? [`${name}: the ${arch} half starts inside the table of the halves`] : []),
    ...(offset % 2 ** align !== 0 ? [`${name}: the ${arch} half does not keep its alignment`] : []),
    ...(offset + size > bytes.length ? [`${name}: the ${arch} half is not inside the file`] : []),
  ]);
  const [first, second] = [...halves].sort((x, y) => x.offset - y.offset);
  if (first.offset + first.size > second.offset) misplaced.push(`${name}: the ${first.arch} half and the ${second.arch} half overlap`);
  if (misplaced.length > 0) return misplaced;
  return halves.flatMap(({ arch, offset, size }) => {
    const half = bytes.subarray(offset, offset + size);
    const program = half.length >= HEADER_SIZE && half.readUInt32LE(0) === MH_MAGIC_64 && archName(half.readUInt32LE(4), half.readUInt32LE(8)) === arch && half.readUInt32LE(12) === MH_EXECUTE;
    if (!program) return [`${name}: the ${arch} half is not an ${arch} program`];
    return arch === 'arm64' && !hasSignature(half) ? [`${name}: the arm64 half has no signature`] : [];
  });
}

/** Whether two files hold the same bytes; files of different sizes, or larger than any payload's, are not read. */
function sameBytes(a, b) {
  const size = lstatSync(a).size;
  return size <= MAX_MEMBER && size === lstatSync(b).size && readFileSync(a).equals(readFileSync(b));
}

/** What is wrong with native-dist/ios/ as the output of a build of this checkout; empty when nothing is. */
function payloadProblems(root, sources) {
  const out = path.join(root, OUT);
  if (!existsSync(out) || !lstatSync(out).isDirectory()) return [`${OUT} is not a folder`];
  const held = filesUnder(out);
  const isFile = (f) => held.includes(f) && lstatSync(path.join(out, f)).isFile();
  const problems = held.filter((f) => !(f === CHECKER || sources.has(f)) || !isFile(f)).map((f) => `${OUT}/${f} is not a file the build writes`);
  for (const f of [CHECKER, ...sources.keys()]) if (!held.includes(f)) problems.push(`${OUT}/${f} is missing`);
  for (const [target, source] of sources) {
    if (isFile(target) && !sameBytes(path.join(out, target), path.join(root, source))) problems.push(`${OUT}/${target} differs from ${source}`);
  }
  if (isFile(CHECKER)) {
    const file = path.join(out, CHECKER);
    const { mode, size } = lstatSync(file);
    if ((mode & 0o111) !== 0o111) problems.push(`${OUT}/${CHECKER} is not executable`);
    if (size > MAX_MEMBER) problems.push(`${OUT}/${CHECKER} is larger than ${MAX_MEMBER} bytes, the most a payload's file may have`);
    else problems.push(...machOProblems(`${OUT}/${CHECKER}`, readFileSync(file)));
  }
  return problems;
}

const [root, ...more] = process.argv.slice(2);
const fields = root === undefined || more.length > 0 ? [] : readFileSync(0, 'utf8').split('\0').slice(0, -1);
if (fields.length === 0 || fields.length % 2 !== 0) {
  process.stderr.write(`${NAME}: run scripts/build-native-ios.sh --check; it gives this script the files to check\n`);
  process.exitCode = 2;
} else {
  const sources = new Map(Array.from({ length: fields.length / 2 }, (_, i) => [fields[i * 2 + 1], fields[i * 2]]));
  const problems = payloadProblems(root, sources);
  for (const p of problems) process.stderr.write(`${NAME}: ${p}\n`);
  if (problems.length === 0) process.stdout.write(`${NAME}: ${OUT}/ holds the ${sources.size + 1} files a build writes\n`);
  process.exitCode = problems.length === 0 ? 0 : 1;
}
