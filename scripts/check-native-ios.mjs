// Checks native-dist/ios/ against this checkout, on any system: the work of `scripts/build-native-ios.sh --check`, which
// runs it with the repository's root as its argument and, on stdin, the files a build copies (each as two NUL-ended
// fields: the path in the repository, the path under native-dist/ios/). Never run it by itself: the script proves which
// repository it is in, and that no link stands on the way.
//
// The folder must hold exactly the checker and those files, each copied file with the checkout's own bytes. The checker
// can't be compared with anything here, nor run on Linux, so its headers are read: executable, exactly the arm64 and
// x86_64 architectures, a program for each, and a signature block in the arm64 half (macOS refuses to run it unsigned).
// That the signature holds and that both halves run is for the release's native-ios job, on a Mac.
// It writes nothing; every problem is a line on stderr, and any problem ends it with 1.
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const NAME = 'build-native-ios';
const OUT = 'native-dist/ios';
const CHECKER = 'izzy-ds-swift-check';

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
const CSMAGIC_EMBEDDED_SIGNATURE = 0xfade0cc0; // <kern/cs_blobs.h>, big-endian

/** Whether `half`, one architecture's Mach-O file, names a signature block that is inside it. */
function hasSignature(half) {
  const commands = half.readUInt32LE(16);
  let at = HEADER_SIZE;
  for (let i = 0; i < commands; i++) {
    if (at + 8 > half.length) return false;
    const size = half.readUInt32LE(at + 4);
    if (size < 8 || at + size > half.length) return false;
    if (half.readUInt32LE(at) === LC_CODE_SIGNATURE) {
      if (size < 16) return false;
      const offset = half.readUInt32LE(at + 8);
      const length = half.readUInt32LE(at + 12);
      return length >= 8 && offset + length <= half.length && half.readUInt32BE(offset) === CSMAGIC_EMBEDDED_SIGNATURE;
    }
    at += size;
  }
  return false;
}

/** What is wrong with the checker's own headers. */
function machOProblems(name, bytes) {
  const count = bytes.length >= 8 && bytes.readUInt32BE(0) === FAT_MAGIC ? bytes.readUInt32BE(4) : 0;
  if (count === 0 || 8 + count * FAT_ARCH_SIZE > bytes.length) return [`${name} is not a universal Mach-O file`];
  const halves = Array.from({ length: count }, (_, i) => {
    const [cpu, sub, offset, size] = [0, 4, 8, 12].map((k) => bytes.readUInt32BE(8 + i * FAT_ARCH_SIZE + k));
    return { arch: archName(cpu, sub), offset, size };
  });
  const held = halves.map((h) => h.arch).sort();
  if (held.join() !== Object.keys(ARCHS).join()) return [`${name} holds ${held.join(' and ')}, not exactly arm64 and x86_64`];
  return halves.flatMap(({ arch, offset, size }) => {
    if (offset + size > bytes.length) return [`${name}: the ${arch} half is not inside the file`];
    const half = bytes.subarray(offset, offset + size);
    const program = half.length >= HEADER_SIZE && half.readUInt32LE(0) === MH_MAGIC_64 && archName(half.readUInt32LE(4), half.readUInt32LE(8)) === arch && half.readUInt32LE(12) === MH_EXECUTE;
    if (!program) return [`${name}: the ${arch} half is not an ${arch} program`];
    return arch === 'arm64' && !hasSignature(half) ? [`${name}: the arm64 half has no signature`] : [];
  });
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
    if (isFile(target) && !readFileSync(path.join(out, target)).equals(readFileSync(path.join(root, source)))) problems.push(`${OUT}/${target} differs from ${source}`);
  }
  if (isFile(CHECKER)) {
    const file = path.join(out, CHECKER);
    if ((lstatSync(file).mode & 0o111) !== 0o111) problems.push(`${OUT}/${CHECKER} is not executable`);
    problems.push(...machOProblems(`${OUT}/${CHECKER}`, readFileSync(file)));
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
