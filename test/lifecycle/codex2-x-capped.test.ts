// Codex re-check round 2 (c/report.md): a capped bytes reader in safe-fs, so the CODEOWNERS size check and the sync drop
// digests read through one checked descriptor, never a stat first and a whole read after it.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readBytesCapped } from '../../src/core/safe-fs.js';
import { CODEOWNERS_MAX_BYTES, codeownersSteps } from '../../src/lifecycle/codeowners.js';
import { testConfig } from '../support/fixtures.js';
import { makeRepo, removeRepo } from '../support/repo.js';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  for (const r of roots.splice(0)) removeRepo(r);
});
const repo = async (files: Record<string, string>) => {
  const r = fs.realpathSync.native(await makeRepo(files));
  roots.push(r);
  return r;
};

describe('readBytesCapped', () => {
  it('returns the bytes of a file within the cap, and marks one past it with its size', async () => {
    const root = await repo({ 'f.bin': 'héllo\n' }); // 7 bytes; test input
    const within = await readBytesCapped(root, 'f.bin', 7);
    expect([Buffer.from(within.bytes).toString('utf8'), within.tooLarge]).toEqual(['héllo\n', false]);
    expect(await readBytesCapped(root, 'f.bin', 6)).toEqual({ bytes: new Uint8Array(0), tooLarge: true, size: 7 });
  });

  it('reads at most one byte past the cap, whatever the file size, and never the whole file', async () => {
    const root = await repo({});
    const big = path.join(root, 'big.bin');
    fs.writeFileSync(big, 'x');
    fs.truncateSync(big, 4 * 1024 * 1024); // a sparse 4 MiB test input
    const probe = await fs.promises.open(big);
    const proto = Object.getPrototypeOf(probe) as { read: (...a: unknown[]) => Promise<{ bytesRead: number }>; readFile: (...a: unknown[]) => Promise<unknown> };
    await probe.close();
    const read = vi.spyOn(proto, 'read');
    const readFile = vi.spyOn(proto, 'readFile');
    expect(await readBytesCapped(root, 'big.bin', 1024)).toMatchObject({ tooLarge: true, size: 4 * 1024 * 1024 });
    const bytes = (await Promise.all(read.mock.results.map((r) => r.value as Promise<{ bytesRead: number }>))).reduce((n, r) => n + r.bytesRead, 0);
    expect(bytes).toBeLessThanOrEqual(1025);
    expect(readFile).not.toHaveBeenCalled();
  });
});

describe('the CODEOWNERS size check reads through the capped reader', () => {
  const WEB = { web: { level: 'strict', source: ['src/**/*.tsx'] } };
  const consumer = () =>
    testConfig({ role: 'consumer', outputs: [], platforms: WEB, home: { url: 'https://example.com/design-home.git', ref: 'izzy-ds-home@0.1.0', commit: 'a'.repeat(40), digest: 'sha256:' + 'b'.repeat(64) } });

  it('a CODEOWNERS that grows past the limit after any stat of it is reported at the size it was read, never read whole', async () => {
    const root = await repo({ '.github/CODEOWNERS': '* @octo-org/team\n' }); // test input: a small team file
    const file = path.join(root, '.github', 'CODEOWNERS');
    // the race, made deterministic: every stat of the file reports it as it was (small), and it grows to past the limit
    // right after the first one, before any read
    const lstat = fs.promises.lstat.bind(fs.promises);
    let grown = false;
    vi.spyOn(fs.promises, 'lstat').mockImplementation((async (p: fs.PathLike, o?: unknown) => {
      const st = await lstat(p, o as never);
      if (String(p) !== file) return st;
      if (!grown) fs.truncateSync(file, CODEOWNERS_MAX_BYTES + 5);
      grown = true;
      return Object.assign(Object.create(Object.getPrototypeOf(st) as object) as fs.Stats, st, { size: 17 });
    }) as typeof fs.promises.lstat);
    syncBuiltinESMExports();
    const probe = await fs.promises.open(file);
    const readFile = vi.spyOn(Object.getPrototypeOf(probe) as { readFile: (...a: unknown[]) => Promise<unknown> }, 'readFile');
    await probe.close();
    if (!grown) fs.truncateSync(file, CODEOWNERS_MAX_BYTES + 5); // a reader that stats nothing meets it grown too
    const out = await codeownersSteps(root, consumer(), [], ['@octo-org/design-system']);
    expect(readFile).not.toHaveBeenCalled();
    expect(out.steps).toEqual([]);
    expect(out.conflicts).toEqual([{ path: '.github/CODEOWNERS', reason: expect.stringMatching(/^it is already 3000005 bytes, and GitHub ignores a CODEOWNERS file of 3,000,000 bytes or more/) }]);
  });
});
