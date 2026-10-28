import { describe, expect, it } from 'vitest';
import { lifecycleStub } from './helpers/adapter-stub.js';
import { readTree } from './helpers/tree.js';
import { makeRepo, removeRepo } from '../support/repo.js';
import { testConfig } from '../support/fixtures.js';

// Test inputs throughout.
describe('lifecycleStub', () => {
  it('overrides detect, scan and installSteps and records the calls in order', async () => {
    const stub = lifecycleStub('web', { detect: true, scan: { unsupported: ['styled-components'] }, installSteps: () => new Error('x') });
    expect(await stub.detect('/x')).toBe(true);
    const section = await stub.scan('/x');
    expect(section.platform).toBe('web');
    expect(section.unsupported).toEqual(['styled-components']);
    expect(section.markdown).toBe('');
    const ctx = { root: '/x', config: testConfig(), mode: 'init' as const, packageManager: 'npm' as const, plannedFiles: new Map<string, string>() };
    await expect(stub.installSteps(ctx)).rejects.toThrow('x');
    expect(stub.calls.map((c) => c.method)).toEqual(['detect', 'scan', 'installSteps']);
  });
  it('defaults: detect false, empty scan, no steps', async () => {
    const stub = lifecycleStub('ios');
    expect(await stub.detect('/x')).toBe(false);
    expect(await stub.scan('/x')).toEqual({ platform: 'ios', markdown: '', values: [], unsupported: [] });
    const ctx = { root: '/x', config: testConfig(), mode: 'adopt' as const, packageManager: 'pnpm' as const, plannedFiles: new Map<string, string>() };
    expect(await stub.installSteps(ctx)).toEqual([]);
  });
});

describe('readTree', () => {
  it('returns every file keyed by repo path', async () => {
    const root = await makeRepo({ 'a.txt': 'A', 'd/e/b.txt': 'B' });
    try {
      expect(await readTree(root)).toEqual({ 'a.txt': 'A', 'd/e/b.txt': 'B' });
    } finally {
      await removeRepo(root);
    }
  });
});
