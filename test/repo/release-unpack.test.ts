// scripts/unpack-native.mjs (review 1 of PR #80, L04): the pack job's unpacking of the native jobs' archives. It reads
// each `native-<platform>.tar` itself and accepts only POSIX ustar regular files and folders under
// native-dist/<platform>/, refusing, by name, everything else, before it writes anything. Every archive here is a
// test input: built in the test by `ustar()` below, or by the system's `tar` on test-input files.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runScript, scratchRepo, writeAt } from '../helpers/release-scratch.js';
import { tempDir } from '../helpers/temp.js';

const SCRIPT = 'scripts/unpack-native.mjs';
const posix = process.platform !== 'win32';

type Member = { name: string; type?: string; mode?: number; data?: string; prefix?: string; magic?: 'ustar' | 'gnu' | 'none'; linkname?: string; badSum?: boolean };

/** A tar archive of `members` in the ustar layout (or GNU's or v7's header form, for refusals): test input. */
function ustar(members: Member[]): Buffer {
  const blocks: Buffer[] = [];
  const octal = (h: Buffer, at: number, len: number, n: number) => h.write(`${n.toString(8).padStart(len - 1, '0')}\0`, at, len, 'latin1');
  for (const m of members) {
    const data = Buffer.from(m.data ?? '', 'utf8');
    const h = Buffer.alloc(512);
    h.write(m.name, 0, 100, 'utf8');
    octal(h, 100, 8, m.mode ?? 0o644);
    octal(h, 108, 8, 501);
    octal(h, 116, 8, 20);
    octal(h, 124, 12, data.length);
    octal(h, 136, 12, 1_765_000_000);
    h.write(m.type ?? '0', 156, 1, 'latin1');
    if (m.linkname !== undefined) h.write(m.linkname, 157, 100, 'utf8');
    const magic = m.magic ?? 'ustar';
    if (magic === 'ustar') h.write('ustar\u000000', 257, 8, 'latin1');
    if (magic === 'gnu') h.write('ustar  \u0000', 257, 8, 'latin1');
    if (m.prefix !== undefined) h.write(m.prefix, 345, 155, 'utf8');
    h.fill(' ', 148, 156);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(`${(m.badSum ? sum + 1 : sum).toString(8).padStart(6, '0')}\0 `, 148, 8, 'latin1');
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

/** `archive` with a nonzero byte at `at` (inside a member's zero padding): test input. */
function padded(archive: Buffer, at: number): Buffer {
  const copy = Buffer.from(archive);
  copy[at] = 0x41;
  return copy;
}

/** A temp repository holding the script, and a staging folder holding `archives` (file name → bytes). */
function staged(archives: Record<string, Buffer>) {
  const repo = scratchRepo([SCRIPT]);
  const staging = path.join(repo, 'native-staging');
  mkdirSync(staging);
  for (const [name, bytes] of Object.entries(archives)) writeFileSync(path.join(staging, name), bytes);
  return { repo, staging };
}

const platformsIn = (staging: string) => readdirSync(staging).flatMap((f) => /^native-(.+)\.tar$/.exec(f)?.[1] ?? []);
/** Unpacks, expecting `platforms`: by default the very archives in the staging folder. */
const unpack = (repo: string, staging: string, platforms = platformsIn(staging)) => runScript(repo, SCRIPT, [staging, ...platforms]);

describe('unpack-native.mjs', () => {
  it.skipIf(!posix)("unpacks the system tar's ustar archive, keeping each file's bytes and its executable bit", () => {
    const src = tempDir('izzy-unpack-src-');
    writeAt(src, 'native-dist/ios/tool', '#!/bin/sh\necho test input\n');
    chmodSync(path.join(src, 'native-dist/ios/tool'), 0o755);
    writeAt(src, 'native-dist/ios/lib/data.json', '{"test":"input"}\n');
    chmodSync(path.join(src, 'native-dist/ios/lib/data.json'), 0o644);
    const tarFile = path.join(src, 'native-ios.tar');
    execFileSync('tar', ['--format=ustar', '-cf', tarFile, 'native-dist/ios'], { cwd: src, env: { ...process.env, COPYFILE_DISABLE: '1' } });
    const { repo, staging } = staged({ 'native-ios.tar': readFileSync(tarFile) });
    const r = unpack(repo, staging);
    expect(r.status, r.out).toBe(0);
    expect(readFileSync(path.join(repo, 'native-dist/ios/tool'), 'utf8')).toBe('#!/bin/sh\necho test input\n');
    expect(statSync(path.join(repo, 'native-dist/ios/tool')).mode & 0o777).toBe(0o755);
    expect(readFileSync(path.join(repo, 'native-dist/ios/lib/data.json'), 'utf8')).toBe('{"test":"input"}\n');
    expect(statSync(path.join(repo, 'native-dist/ios/lib/data.json')).mode & 0o777).toBe(0o644);
  });

  it('unpacks archives for two platforms, and a name split into prefix and name', () => {
    const long = `${'a'.repeat(60)}/${'b'.repeat(60)}`;
    const { repo, staging } = staged({
      'native-ios.tar': ustar([{ name: 'native-dist/ios/', type: '5', mode: 0o755 }, { name: 'native-dist/ios/a.json', data: 'test input ios\n' }]),
      'native-android.tar': ustar([{ prefix: `native-dist/android/${long}`, name: 'c.json', data: 'test input android\n' }]),
    });
    const r = unpack(repo, staging);
    expect(r.status, r.out).toBe(0);
    expect(readFileSync(path.join(repo, 'native-dist/ios/a.json'), 'utf8')).toBe('test input ios\n');
    expect(readFileSync(path.join(repo, `native-dist/android/${long}/c.json`), 'utf8')).toBe('test input android\n');
  });

  it('exits 0 and writes nothing when no platform is expected and there is no archive', () => {
    const { repo, staging } = staged({});
    const r = unpack(repo, staging);
    expect(r.status, r.out).toBe(0);
    expect(existsSync(path.join(repo, 'native-dist'))).toBe(false);
    const missing = runScript(repo, SCRIPT, [path.join(repo, 'no-such-folder')]);
    expect(missing.status, missing.out).toBe(0);
    expect(existsSync(path.join(repo, 'native-dist'))).toBe(false);
  });

  // The release's pack job downloads by a pattern, which finds nothing without failing (review 1 of PR #184): the
  // platforms its native jobs build are named, and the archives must be exactly theirs.
  const one = (platform: string) => ustar([{ name: `native-dist/${platform}/a`, data: 'test input\n' }]);
  const mismatches: [string, Record<string, Buffer>, string[], string][] = [
    ['an expected archive that is missing', { 'native-ios.tar': one('ios') }, ['android', 'ios'], 'native-android.tar is missing'],
    ['an empty staging folder when a platform is expected', {}, ['android'], 'native-android.tar is missing'],
    ['an archive of a platform that is not expected', { 'native-android.tar': one('android'), 'native-ios.tar': one('ios') }, ['android'], 'native-ios.tar is not expected'],
    ['any archive when no platform is expected', { 'native-ios.tar': one('ios') }, [], 'native-ios.tar is not expected'],
    ['a platform named twice', { 'native-ios.tar': one('ios') }, ['ios', 'ios'], 'usage'],
    ['an expected platform that is no platform name', { 'native-ios.tar': one('ios') }, ['ios', 'native-dist/x'], 'usage'],
  ];
  for (const [what, archives, platforms, names] of mismatches) {
    it(`refuses ${what}, and writes nothing`, () => {
      const { repo, staging } = staged(archives);
      const r = unpack(repo, staging, platforms);
      expect(r.status, r.out).toBe(1);
      expect(r.out).toContain(names);
      expect(existsSync(path.join(repo, 'native-dist'))).toBe(false);
    });
  }

  it('refuses a staging folder that does not exist when a platform is expected', () => {
    const { repo } = staged({});
    const r = unpack(repo, path.join(repo, 'no-such-folder'), ['android']);
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain('native-android.tar is missing');
  });

  // Each refusal names what it refuses and writes nothing: one good archive beside it stays unpacked too.
  const refusals: [string, Record<string, Buffer>, string][] = [
    ['an absolute path', { 'native-ios.tar': ustar([{ name: '/native-dist/ios/x', data: 'x' }]) }, '/native-dist/ios/x'],
    ['a .. part', { 'native-ios.tar': ustar([{ name: 'native-dist/ios/../android/x', data: 'x' }]) }, 'native-dist/ios/../android/x'],
    ['a . part', { 'native-ios.tar': ustar([{ name: './native-dist/ios/x', data: 'x' }]) }, './native-dist/ios/x'],
    ['a backslash', { 'native-ios.tar': ustar([{ name: 'native-dist/ios/a\\b', data: 'x' }]) }, JSON.stringify('native-dist/ios/a\\b')],
    ['a symbolic link', { 'native-ios.tar': ustar([{ name: 'native-dist/ios/link', type: '2', linkname: '/etc/passwd' }]) }, 'native-dist/ios/link'],
    ['a hard link', { 'native-ios.tar': ustar([{ name: 'native-dist/ios/a', data: 'x' }, { name: 'native-dist/ios/hard', type: '1', linkname: 'native-dist/ios/a' }]) }, 'native-dist/ios/hard'],
    ['a FIFO', { 'native-ios.tar': ustar([{ name: 'native-dist/ios/fifo', type: '6' }]) }, 'native-dist/ios/fifo'],
    ['a character device', { 'native-ios.tar': ustar([{ name: 'native-dist/ios/dev', type: '3' }]) }, 'native-dist/ios/dev'],
    ['a duplicate path', { 'native-ios.tar': ustar([{ name: 'native-dist/ios/a', data: 'x' }, { name: 'native-dist/ios/a', data: 'y' }]) }, 'native-dist/ios/a'],
    ['a pax extended header', { 'native-ios.tar': ustar([{ name: 'PaxHeader/x', type: 'x', data: '30 path=native-dist/ios/long\n' }]) }, 'pax'],
    ['a GNU long name', { 'native-ios.tar': ustar([{ name: '././@LongLink', type: 'L', magic: 'gnu', data: 'native-dist/ios/long\n' }]) }, 'GNU'],
    ['a GNU-form header', { 'native-ios.tar': ustar([{ name: 'native-dist/ios/a', magic: 'gnu', data: 'x' }]) }, 'GNU'],
    ['a v7 header with no magic', { 'native-ios.tar': ustar([{ name: 'native-dist/ios/a', magic: 'none', data: 'x' }]) }, 'ustar'],
    ['a bad header checksum', { 'native-ios.tar': ustar([{ name: 'native-dist/ios/a', data: 'x', badSum: true }]) }, 'checksum'],
    ["another platform's path", { 'native-ios.tar': ustar([{ name: 'native-dist/android/x', data: 'x' }]) }, 'native-dist/android/x'],
    ['a path outside native-dist', { 'native-ios.tar': ustar([{ name: 'dist/cli/index.js', data: 'x' }]) }, 'dist/cli/index.js'],
    ['the native manifest', { 'native-ios.tar': ustar([{ name: 'native-dist/manifest.json', data: '{}' }]) }, 'native-dist/manifest.json'],
    ['a file at the platform folder itself', { 'native-ios.tar': ustar([{ name: 'native-dist/ios', data: 'x' }]) }, 'native-dist/ios'],
    ['a truncated archive', { 'native-ios.tar': ustar([{ name: 'native-dist/ios/a', data: 'x'.repeat(2000) }]).subarray(0, 1024) }, 'native-ios.tar'],
    ['an archive cut between its two end-of-archive blocks', { 'native-ios.tar': ustar([{ name: 'native-dist/ios/a', data: 'x' }]).subarray(0, 512 * 3) }, 'end-of-archive'],
    ['nonzero bytes in a member\'s padding', { 'native-ios.tar': padded(ustar([{ name: 'native-dist/ios/a', data: 'x' }]), 512 + 1) }, 'padding'],
    ['two paths that differ only by case', { 'native-ios.tar': ustar([{ name: 'native-dist/ios/Checker', data: 'x' }, { name: 'native-dist/ios/checker', data: 'y' }]) }, 'native-dist/ios/checker'],
    ['a file that is not a native archive', { 'native-ios.tar': ustar([{ name: 'native-dist/ios/a', data: 'x' }]), 'other.tar': ustar([]) }, 'other.tar'],
  ];
  for (const [what, archives, names] of refusals) {
    it(`refuses ${what}, naming it, and writes nothing`, () => {
      const { repo, staging } = staged({ ...archives, 'native-zz.tar': ustar([{ name: 'native-dist/zz/ok', data: 'test input\n' }]) });
      const r = unpack(repo, staging);
      expect(r.status, r.out).toBe(1);
      expect(r.out).toContain(names);
      expect(existsSync(path.join(repo, 'native-dist'))).toBe(false);
    });
  }

  it('writes only into a fresh native-dist/: one already there is refused', () => {
    const { repo, staging } = staged({ 'native-ios.tar': ustar([{ name: 'native-dist/ios/a', data: 'test input\n' }]) });
    mkdirSync(path.join(repo, 'native-dist'));
    const r = unpack(repo, staging);
    expect(r.status).toBe(1);
    expect(r.out).toContain('native-dist');
    expect(existsSync(path.join(repo, 'native-dist/ios'))).toBe(false);
  });

  // an option is no folder: taken for one that does not exist, it would exit 0 having unpacked nothing (review 2 of PR #184)
  it.each([[[]], [['']], [['--check']], [['-h']], [['--check', 'android']]])('refuses a call with no staging folder first: %j', (args) => {
    const repo = scratchRepo([SCRIPT]);
    const r = runScript(repo, SCRIPT, args);
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain('usage: node scripts/unpack-native.mjs');
  });
});
