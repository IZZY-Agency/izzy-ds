// Codex review A4-19: the scan reads PRODUCT.md as it reads DESIGN.md, through a read bounded at 1 MiB, so a PRODUCT.md
// this user can't read, or one too large, is a problem in the report, never "found".
import { chmod } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { renderAdoptionReport, runScan } from '../../src/lifecycle/adopt/scan.js';
import { makeRepo, removeRepo } from '../support/repo.js';

const roots: string[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) await removeRepo(r);
});
const repo = async (files: Record<string, string>) => {
  const r = await makeRepo(files);
  roots.push(r);
  return r;
};

describe('PRODUCT.md is read, bounded, by the scan (A4-19)', () => {
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('shows an unreadable PRODUCT.md (EACCES) as a problem', async () => {
    const root = await repo({ 'PRODUCT.md': '# Product (test input)\n' });
    await chmod(path.join(root, 'PRODUCT.md'), 0o000);
    try {
      const scan = await runScan(root, []);
      expect(scan.problems?.product?.kind).toBe('unreadable');
      expect(renderAdoptionReport(scan, '0.1.0', '2026-11-27', 'npx izzy-ds@0.1.0')).toMatch(/PRODUCT\.md: found, but izzy-ds can't read it \(EACCES/);
    } finally {
      await chmod(path.join(root, 'PRODUCT.md'), 0o644);
    }
  });

  it('shows a PRODUCT.md larger than 1 MiB as a problem, never as an error', async () => {
    const root = await repo({ 'PRODUCT.md': `# Product (test input)\n${'a'.repeat(1024 * 1024)}` });
    const scan = await runScan(root, []);
    expect(scan.problems?.product?.kind).toBe('too-large');
    expect(renderAdoptionReport(scan, '0.1.0', '2026-11-27', 'npx izzy-ds@0.1.0')).toMatch(/PRODUCT\.md: found, but it is larger than 1 MiB/);
  });

  it('still finds a readable PRODUCT.md with no problem', async () => {
    const scan = await runScan(await repo({ 'PRODUCT.md': '# Product (test input)\n' }), []);
    expect([scan.product, scan.problems?.product]).toEqual([true, undefined]);
  });
});
