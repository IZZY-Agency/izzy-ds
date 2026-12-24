// `scripts/build-native-ios.sh --check`, which the release's pack job runs on Ubuntu on the payload it unpacked. Each
// case runs a COPY of the scripts in a temp git checkout whose files, checker included, are test inputs. No macOS tool
// is reachable: `swift`, `lipo` and `codesign` are stand-ins that fail the run.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../helpers/temp.js';

const REPO = path.resolve(import.meta.dirname, '../..');
const KIT = 'native/ios/IzzyDSTestKit';
const CHECKER = 'izzy-ds-swift-check';

function write(file: string, bytes: string | Buffer = 'test input\n', mode = 0o644): string {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  chmodSync(file, mode);
  return file;
}
const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
const git = (root: string, args: string[]) => execFileSync('git', ['-c', 'core.excludesFile=/dev/null', ...args], { cwd: root, encoding: 'utf8', env: cleanEnv() });

// ---- a universal binary's headers (test input: headers and signature block only, no code) ----
const X86_64 = { cpu: 0x01000007, sub: 3 };
const ARM64 = { cpu: 0x0100000c, sub: 0 };
interface Slice { cpu: number; sub: number; signed?: boolean; own?: { cpu: number; sub: number }; magic?: number; filetype?: number; signature?: Partial<{ offset: number; size: number; magic: number; length: number; count: number; at: number; blob: number }>; commands?: number; commandBytes?: number }
/** One architecture's Mach-O file: the 64-bit header, one LC_UUID, and with `signed` an LC_CODE_SIGNATURE and its block. */
function thin(s: Slice): Buffer {
  const b = Buffer.alloc(512);
  const own = s.own ?? s;
  const commands = s.commands ?? (s.signed ? 2 : 1);
  [s.magic ?? 0xfeedfacf, own.cpu, own.sub, s.filetype ?? 2, commands, s.commandBytes ?? 24 + (s.signed ? 16 : 0), 0, 0].forEach((v, i) => b.writeUInt32LE(v, i * 4));
  b.writeUInt32LE(0x1b, 32); // LC_UUID
  b.writeUInt32LE(24, 36);
  if (s.signed) {
    [0x1d, 16, s.signature?.offset ?? 256, s.signature?.size ?? 64].forEach((v, i) => b.writeUInt32LE(v, 56 + i * 4)); // LC_CODE_SIGNATURE
    // the container: its magic, its length and the number of its blocks, then the index (a type and an offset for each)
    const block = s.signature ?? {};
    [block.magic ?? 0xfade0cc0, block.length ?? 64, block.count ?? 1, 0, block.at ?? 20].forEach((v, i) => b.writeUInt32BE(v, 256 + i * 4));
    b.writeUInt32BE(0xfade0c02, 276); // the one block, a code directory: its magic and its length
    b.writeUInt32BE(block.blob ?? 44, 280);
  }
  return b;
}
type Row = Partial<{ offset: number; size: number; align: number }>;
function universal(slices: Slice[], o: { magic?: number; count?: number; rows?: Row[] } = {}): Buffer {
  const head = Buffer.alloc(4096);
  head.writeUInt32BE(o.magic ?? 0xcafebabe, 0);
  head.writeUInt32BE(o.count ?? slices.length, 4);
  slices.forEach((s, i) => [s.cpu, s.sub, o.rows?.[i]?.offset ?? 4096 + i * 512, o.rows?.[i]?.size ?? 512, o.rows?.[i]?.align ?? 9].forEach((v, k) => head.writeUInt32BE(v, 8 + i * 20 + k * 4)));
  return Buffer.concat([head, ...slices.map(thin)]);
}
const SIGNED: Slice = { ...ARM64, signed: true };
const GOOD = universal([X86_64, SIGNED]);

/** A checkout shaped like the repository, as far as the scripts read it, with the payload a build of it writes. */
function built(): string {
  const root = realpathSync(tempDir('izzy-ds-check-native-ios-'));
  mkdirSync(path.join(root, 'scripts'));
  for (const name of ['build-native-ios.sh', 'check-native-ios.mjs', 'write-native-manifest.mjs']) copyFileSync(path.join(REPO, 'scripts', name), path.join(root, 'scripts', name));
  write(path.join(root, 'native/ios/IzzyDSSwiftCheck/Package.swift'));
  write(path.join(root, 'native/ios/rules.json'), '{"test input":"rules"}\n');
  write(path.join(root, KIT, 'Package.swift'), '// test input: package\n');
  write(path.join(root, KIT, 'Sources/Kit/Kit.swift'), '// test input: kit\n');
  write(path.join(root, KIT, 'Tests/KitTests/Tests.swift'), '// test input: tests\n');
  git(root, ['init', '-q']);
  git(root, ['add', '-A', '--', 'scripts', 'native']);
  write(path.join(root, 'native-dist/android/keep.txt'));
  write(out(root, CHECKER), GOOD, 0o755);
  write(out(root, 'rules.json'), '{"test input":"rules"}\n');
  write(out(root, 'IzzyDSTestKit/Package.swift'), '// test input: package\n');
  write(out(root, 'IzzyDSTestKit/Sources/Kit/Kit.swift'), '// test input: kit\n');
  return root;
}
const out = (root: string, rel = '') => path.join(root, 'native-dist/ios', rel);

function check(root: string, os = 'Linux') {
  const bin = tempDir('izzy-ds-check-native-ios-bin-');
  write(path.join(bin, 'uname'), `#!/bin/sh\necho ${os}\n`, 0o755);
  for (const tool of ['swift', 'lipo', 'codesign', 'xcrun']) write(path.join(bin, tool), `#!/bin/sh\necho "test input: ${tool} was run" >&2\nexit 9\n`, 0o755);
  return spawnSync('/bin/bash', [path.join(root, 'scripts/build-native-ios.sh'), '--check'], { cwd: tempDir('izzy-ds-check-cwd-'), encoding: 'utf8', env: { ...cleanEnv(), PATH: `${bin}:${process.env.PATH}` } });
}
/** Every file outside .git with its bytes, mode and time. */
const snapshot = (root: string) => (readdirSync(root, { recursive: true, withFileTypes: true }))
  .filter((e) => e.isFile() && !path.join(e.parentPath, e.name).includes(`${path.sep}.git${path.sep}`))
  .map((e) => { const f = path.join(e.parentPath, e.name); const st = statSync(f); return [f, st.mode, st.mtimeMs, readFileSync(f, 'base64')]; }).sort();

describe.skipIf(process.platform === 'win32')('scripts/build-native-ios.sh --check', () => {
  it.each(['Linux', 'Darwin'])('on %s accepts what a build of this checkout writes, runs no macOS tool and changes nothing', (os) => {
    const root = built();
    const before = snapshot(root);
    const r = check(root, os);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('native-dist/ios/ holds the 4 files a build writes');
    expect(snapshot(root)).toEqual(before);
  });

  it('accepts the two architectures in either order', () => {
    const root = built();
    write(out(root, CHECKER), universal([{ ...ARM64, signed: true }, X86_64]), 0o755);
    const r = check(root);
    expect(r.status, r.stderr).toBe(0);
  });

  const setChecker = (bytes: Buffer) => (root: string) => { write(out(root, CHECKER), bytes, 0o755); };
  const broken: [string, (root: string) => void, string][] = [
    ['no payload at all', (r) => rmSync(out(r), { recursive: true }), 'native-dist/ios is not a folder'],
    ['a payload without the checker', (r) => rmSync(out(r, CHECKER)), `native-dist/ios/${CHECKER} is missing`],
    ['a payload without the rules', (r) => rmSync(out(r, 'rules.json')), 'native-dist/ios/rules.json is missing'],
    ['a payload without a kit file', (r) => rmSync(out(r, 'IzzyDSTestKit/Sources'), { recursive: true }), 'native-dist/ios/IzzyDSTestKit/Sources/Kit/Kit.swift is missing'],
    ['a file no build writes', (r) => { write(out(r, 'extra.txt')); }, 'native-dist/ios/extra.txt is not a file the build writes'],
    ["the kit's own tests", (r) => { write(out(r, 'IzzyDSTestKit/Tests/KitTests/Tests.swift'), '// test input: tests\n'); }, 'native-dist/ios/IzzyDSTestKit/Tests/KitTests/Tests.swift is not a file the build writes'],
    ['rules that differ from the checkout', (r) => { write(out(r, 'rules.json'), '{}\n'); }, 'native-dist/ios/rules.json differs from native/ios/rules.json'],
    ['a kit file that differs from the checkout', (r) => { write(out(r, 'IzzyDSTestKit/Package.swift'), '// test input: other\n'); }, `native-dist/ios/IzzyDSTestKit/Package.swift differs from ${KIT}/Package.swift`],
    ['a link in place of a file', (r) => { rmSync(out(r, 'rules.json')); symlinkSync('../../native/ios/rules.json', out(r, 'rules.json')); }, 'native-dist/ios/rules.json is not a file the build writes'],
    ['a checker that lost its executable bit', (r) => chmodSync(out(r, CHECKER), 0o644), `native-dist/ios/${CHECKER} is not executable`],
    ['an empty checker', setChecker(Buffer.alloc(0)), 'is not a universal Mach-O file'],
    ['a script in place of the checker', setChecker(Buffer.from('#!/bin/sh\necho 1\n')), 'is not a universal Mach-O file'],
    ['a checker for one architecture, not joined', setChecker(thin({ ...ARM64, signed: true })), 'is not a universal Mach-O file'],
    ['a checker that holds arm64 only', setChecker(universal([{ ...ARM64, signed: true }])), 'holds 1 architectures, not exactly arm64 and x86_64'],
    ['a checker that holds x86_64 only', setChecker(universal([X86_64])), 'holds 1 architectures, not exactly arm64 and x86_64'],
    ['a checker with a third architecture', setChecker(universal([X86_64, { ...ARM64, signed: true }, { cpu: ARM64.cpu, sub: 2 }])), 'holds 3 architectures, not exactly arm64 and x86_64'],
    ['a checker with arm64e for arm64', setChecker(universal([X86_64, { cpu: ARM64.cpu, sub: 2, signed: true }])), 'not exactly arm64 and x86_64'],
    ['a half that is another architecture than the table says', setChecker(universal([X86_64, { ...ARM64, signed: true, own: X86_64 }])), 'the arm64 half is not an arm64 program'],
    ['a half that is no Mach-O file', setChecker(universal([{ ...X86_64, magic: 0 }, { ...ARM64, signed: true }])), 'the x86_64 half is not an x86_64 program'],
    ['a half that is a library', setChecker(universal([{ ...X86_64, filetype: 6 }, { ...ARM64, signed: true }])), 'the x86_64 half is not an x86_64 program'],
    ['an unsigned arm64 half', setChecker(universal([X86_64, ARM64])), 'the arm64 half has no signature'],
    ['an arm64 half whose signature block lies outside it', setChecker(universal([X86_64, { ...ARM64, signed: true, signature: { offset: 480, size: 64 } }])), 'the arm64 half has no signature'],
    ['an arm64 half whose signature block is empty', setChecker(universal([X86_64, { ...ARM64, signed: true, signature: { size: 0 } }])), 'the arm64 half has no signature'],
    ['an arm64 half whose signature block is something else', setChecker(universal([X86_64, { ...ARM64, signed: true, signature: { magic: 0 } }])), 'the arm64 half has no signature'],
    ['a checker cut short', setChecker(GOOD.subarray(0, GOOD.length - 256)), 'the arm64 half is not inside the file'],
    ['a table longer than the file', setChecker(universal([X86_64, ARM64], { count: 0xffffffff }).subarray(0, 64)), 'holds 4294967295 architectures, not exactly arm64 and x86_64'],
    ['a checker cut inside its table', setChecker(GOOD.subarray(0, 40)), 'is not a universal Mach-O file'],
    // the review's example: a damaged size, with both headers whole and both ends inside the file
    ['a first half that reaches into the second', setChecker(universal([X86_64, SIGNED], { rows: [{ size: 1024 }] })), 'the x86_64 half and the arm64 half overlap'],
    ['two halves at one place', setChecker(universal([X86_64, SIGNED], { rows: [{ offset: 4608 }] })), 'the x86_64 half and the arm64 half overlap'],
    ['a half that starts inside the table', setChecker(universal([X86_64, SIGNED], { rows: [{ offset: 32, align: 5 }] })), 'the x86_64 half starts inside the table of the halves'],
    ['a half that does not keep its alignment', setChecker(universal([X86_64, SIGNED], { rows: [{}, { align: 14 }] })), 'the arm64 half does not keep its alignment'],
    ['commands that end before the signature command', setChecker(universal([X86_64, { ...SIGNED, commandBytes: 24 }])), 'the arm64 half has no signature'],
    ['commands that reach past the half', setChecker(universal([X86_64, { ...SIGNED, commandBytes: 4096 }])), 'the arm64 half has no signature'],
    // the signature command itself is whole and valid in these two
    ['a signature followed by a declared command that is not there', setChecker(universal([X86_64, { ...SIGNED, commands: 3 }])), 'the arm64 half has no signature'],
    ['commands that do not fill the size declared for them', setChecker(universal([X86_64, { ...SIGNED, commandBytes: 48 }])), 'the arm64 half has no signature'],
    ['a signature block that starts inside the commands', setChecker(universal([X86_64, { ...SIGNED, signature: { offset: 40 } }])), 'the arm64 half has no signature'],
    ['a signature block of eight bytes', setChecker(universal([X86_64, { ...SIGNED, signature: { size: 8 } }])), 'the arm64 half has no signature'],
    ['a signature longer than its block', setChecker(universal([X86_64, { ...SIGNED, signature: { length: 65 } }])), 'the arm64 half has no signature'],
    ['a signature with an empty index', setChecker(universal([X86_64, { ...SIGNED, signature: { count: 0 } }])), 'the arm64 half has no signature'],
    ['a signature whose index is longer than it', setChecker(universal([X86_64, { ...SIGNED, signature: { count: 0xffffffff } }])), 'the arm64 half has no signature'],
    ['a signature whose index names a place inside the index', setChecker(universal([X86_64, { ...SIGNED, signature: { at: 8 } }])), 'the arm64 half has no signature'],
    ['a signature whose index names a place outside it', setChecker(universal([X86_64, { ...SIGNED, signature: { at: 60 } }])), 'the arm64 half has no signature'],
    ['a signature with a part that reaches past its end', setChecker(universal([X86_64, { ...SIGNED, signature: { blob: 45 } }])), 'the arm64 half has no signature'],
  ];
  it.each(broken)('refuses %s, naming it, and changes nothing', (_name, change, message) => {
    const root = built();
    change(root);
    const before = snapshot(root);
    const r = check(root);
    expect(r.status, r.stderr).toBe(1);
    expect(r.stderr).toContain(message);
    expect(snapshot(root)).toEqual(before);
  });

  // 3 GiB of nothing (a sparse file, test input): more than Node reads into one buffer, so it can only be refused unread
  it.each([
    ['a checker', CHECKER, 0o755, `${CHECKER} is larger than 67108864 bytes`],
    ['a copied file', 'rules.json', 0o644, 'rules.json differs from native/ios/rules.json'],
  ])('refuses %s of 3 GiB without reading it', (_name, file, mode, message) => {
    const root = built();
    truncateSync(write(out(root, file), '', mode), 3 * 1024 ** 3);
    const r = check(root);
    expect(r.status, r.stderr).toBe(1);
    expect(r.stderr).toContain(message);
  });
  it('has the size limit of the unpacker', () => {
    const limit = /^const MAX_MEMBER = (.+);$/m;
    const of = (name: string) => limit.exec(readFileSync(path.join(REPO, 'scripts', name), 'utf8'))?.[1];
    expect(of('unpack-native.mjs')).toBe('64 * 1024 * 1024');
    expect(of('check-native-ios.mjs')).toBe(of('unpack-native.mjs'));
  });

  // gone from git and from the payload, so the two still agree
  it.each([
    ['native/ios/rules.json', 'rules.json'],
    [`${KIT}/Package.swift`, 'IzzyDSTestKit/Package.swift'],
  ])('refuses a checkout that lost %s, though the payload lost it too', (source, target) => {
    const root = built();
    git(root, ['rm', '-q', '--cached', '--', source]);
    rmSync(out(root, target));
    const r = check(root);
    expect(r.status, r.stdout).toBe(1);
    expect(r.stderr).toContain(`git lists no ${source}`);
    expect(r.stdout).toBe('');
  });

  it('names every problem, not the first one only', () => {
    const root = built();
    rmSync(out(root, 'rules.json'));
    write(out(root, 'extra.txt'));
    const r = check(root);
    expect(r.stderr).toContain('rules.json is missing');
    expect(r.stderr).toContain('extra.txt is not a file');
  });

  it('refuses a linked output folder and a second argument, and changes nothing', () => {
    const root = built();
    const elsewhere = tempDir('izzy-ds-check-elsewhere-');
    rmSync(out(root), { recursive: true });
    symlinkSync(elsewhere, path.join(root, 'native-dist/ios'));
    const linked = check(root);
    expect(linked.status).toBe(1);
    expect(linked.stderr).toContain('is a symbolic link');
    const two = spawnSync('/bin/bash', [path.join(root, 'scripts/build-native-ios.sh'), '--check', '--no-manifest'], { encoding: 'utf8', env: cleanEnv() });
    expect(two.status).toBe(2);
    expect(two.stderr).toContain('usage:');
  });
});
