// scripts/write-native-manifest.mjs against the kit's own reader (review 1 of PR #80, L11-L14): the writer accepts
// exactly the native paths and sizes the kit's reader and trust snapshot accept, hashes each file from one descriptor,
// reports every malformed manifest the same way, and stages its temp file outside native-dist/. Every native file here
// is a test input written into a temp copy of the repository.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, readdirSync, readFileSync, realpathSync, truncateSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseNativeManifest, verifiedNativePath } from '../../src/core/native.js';
import { MAX_DIGESTED_FILE } from '../../src/lifecycle/trust/store.js';
import { ROOT, runScript, scratchRepo, writeAt } from '../helpers/release-scratch.js';

const SCRIPT = 'scripts/write-native-manifest.mjs';
const MANIFEST = 'native-dist/manifest.json';
const posix = process.platform !== 'win32';
const sha = (bytes: Uint8Array) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const repoWith = () => scratchRepo([SCRIPT, 'package.json']);
const stagedAtRoot = (repo: string) => readdirSync(repo).filter((n) => n.startsWith('.native-manifest'));

describe('write-native-manifest.mjs and the kit reader agree', () => {
  // test inputs: native file names, each under native-dist/
  const ACCEPTED = ['ios/bin/izzy-ds-lint', 'android/lib with space.so', 'ios/café.json', 'ios/[x].txt', 'ios/-dash', 'ios/C:x', 'ios/.hidden'];
  const REFUSED = ['ios/a\\b'];

  it.skipIf(!posix)('every native path the writer accepts, the reader verifies', async () => {
    for (const name of ACCEPTED) {
      const repo = repoWith();
      const rel = `native-dist/${name}`;
      writeAt(repo, rel, `test input ${name}\n`);
      const r = runScript(repo, SCRIPT);
      expect(r.status, `${name}: ${r.out}`).toBe(0);
      expect(await verifiedNativePath(rel, repo), name).toBe(realpathSync(path.join(repo, rel)));
    }
  });

  it.skipIf(!posix)('every native path the reader refuses, the writer refuses, naming it and writing nothing', async () => {
    for (const name of REFUSED) {
      const repo = repoWith();
      const rel = `native-dist/${name}`;
      writeAt(repo, rel, 'test input\n');
      const r = runScript(repo, SCRIPT);
      expect(r.status, name).toBe(1);
      expect(r.out, name).toContain(rel);
      expect(existsSync(path.join(repo, MANIFEST)), name).toBe(false);
      // the reader, given a manifest that lists the file with its true digest (test input), still refuses it
      writeAt(repo, MANIFEST, `${JSON.stringify({ version: 1, files: { [rel]: sha(readFileSync(path.join(repo, rel))) } })}\n`);
      await expect(verifiedNativePath(rel, repo), name).rejects.toThrow();
    }
  });

  it.skipIf(!posix)("accepts a file of exactly the trust snapshot's size limit and refuses one byte more, naming it", async () => {
    const repo = repoWith();
    const rel = 'native-dist/android/big.bin';
    writeAt(repo, rel, '');
    truncateSync(path.join(repo, rel), MAX_DIGESTED_FILE); // a sparse test input
    const ok = runScript(repo, SCRIPT);
    expect(ok.status, ok.out).toBe(0);
    expect(await verifiedNativePath(rel, repo)).toBe(realpathSync(path.join(repo, rel)));
    truncateSync(path.join(repo, rel), MAX_DIGESTED_FILE + 1);
    for (const args of [[], ['--check']]) {
      const r = runScript(repo, SCRIPT, args);
      expect(r.status, args.join(' ')).toBe(1);
      expect(r.out).toContain(rel);
      expect(r.out).toContain(String(MAX_DIGESTED_FILE));
    }
  });
});

describe('write-native-manifest.mjs hashing (L12)', () => {
  it('hashes a file longer than its read buffer, in pieces, to the digest of the whole file', () => {
    const repo = repoWith();
    const bytes = new Uint8Array(3 * 1024 * 1024 + 7).map((_, i) => (i * 31 + 7) % 251); // test input
    writeAt(repo, 'native-dist/ios/tool', bytes);
    expect(runScript(repo, SCRIPT).status).toBe(0);
    expect(parseNativeManifest(readFileSync(path.join(repo, MANIFEST), 'utf8')).files).toEqual({ 'native-dist/ios/tool': sha(bytes) });
  });

  it.skipIf(!posix)('refuses a FIFO under native-dist without blocking on it', () => {
    const repo = repoWith();
    writeAt(repo, 'native-dist/ios/keep', 'test input\n');
    execFileSync('mkfifo', [path.join(repo, 'native-dist/ios/pipe')]);
    const r = spawnSync(process.execPath, [path.join(repo, SCRIPT)], { encoding: 'utf8', timeout: 20_000 });
    expect(r.signal).toBeNull();
    expect(r.status).toBe(1);
    expect(`${r.stdout}${r.stderr}`).toContain('native-dist/ios/pipe');
  });
});

describe('write-native-manifest.mjs --check on a malformed manifest (L13)', () => {
  // test inputs: manifests the kit's reader refuses
  const MALFORMED = [
    '{"version":1,"files":null}',
    '{"version":1,"files":[]}',
    '{"version":1,"files":"x"}',
    '{"version":1}',
    '{"version":2,"files":{}}',
    '{"version":1,"files":{"native-dist/ios/a":5}}',
    '{"version":1,"files":{"native-dist/ios/a":"sha256:00"}}',
    'null',
    '[]',
    '"manifest"',
    'not json',
  ];

  it('gives the one manifest diagnostic for each, as the kit reader refuses each', () => {
    for (const text of MALFORMED) {
      expect(() => parseNativeManifest(text), text).toThrow();
      const repo = repoWith();
      writeAt(repo, 'native-dist/ios/a', 'test input\n');
      writeAt(repo, MANIFEST, text);
      const r = runScript(repo, SCRIPT, ['--check']);
      expect(r.status, text).toBe(1);
      expect(r.out, text).toContain(`${MANIFEST} is not a valid manifest`);
      expect(r.out, text).not.toMatch(/TypeError|\n\s+at /);
    }
  });
});

describe('write-native-manifest.mjs temp file (L14)', () => {
  it('stages the temp file outside native-dist/ and leaves nothing behind it after a run', () => {
    const repo = repoWith();
    writeAt(repo, 'native-dist/ios/a', 'test input\n');
    expect(runScript(repo, SCRIPT).status).toBe(0);
    expect(readdirSync(path.join(repo, 'native-dist')).sort()).toEqual(['ios', 'manifest.json']);
    expect(stagedAtRoot(repo)).toEqual([]);
  });

  it("never hashes an interrupted run's leftover: it is outside native-dist/", () => {
    const repo = repoWith();
    writeAt(repo, 'native-dist/ios/a', 'test input\n');
    writeAt(repo, '.native-manifest.4242.0123456789abcdef.tmp', '{"version":1,"files":{}}\n'); // test input: a leftover
    expect(runScript(repo, SCRIPT).status).toBe(0);
    expect(Object.keys(parseNativeManifest(readFileSync(path.join(repo, MANIFEST), 'utf8')).files)).toEqual(['native-dist/ios/a']);
  });

  it.skipIf(!posix || process.getuid?.() === 0)('removes its temp file when the rename into native-dist/ fails', () => {
    const repo = repoWith();
    writeAt(repo, 'native-dist/ios/a', 'test input\n');
    const dir = path.join(repo, 'native-dist');
    chmodSync(dir, 0o555);
    try {
      const r = runScript(repo, SCRIPT);
      expect(r.status).toBe(1);
    } finally {
      chmodSync(dir, 0o755);
    }
    expect(stagedAtRoot(repo)).toEqual([]);
    expect(existsSync(path.join(repo, MANIFEST))).toBe(false);
  });

  it('keeps the temp name out of the package and out of git', () => {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { files: string[] };
    expect(pkg.files.filter((f) => f.startsWith('.'))).toEqual([]);
    expect(readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split('\n')).toContain('/.native-manifest.*.tmp');
  });
});
