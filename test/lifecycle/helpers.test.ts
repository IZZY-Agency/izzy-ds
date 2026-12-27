import { promises as fsp } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { lifecycleStub } from './helpers/adapter-stub.js';
import { releaseStops, stopAt } from './helpers/apply-fixture.js';
import { readTree } from './helpers/tree.js';
import { makeRepo, removeRepo } from '../support/repo.js';
import { testConfig } from '../support/fixtures.js';
import { tempDir } from '../helpers/temp.js';

// Test inputs throughout.
describe('lifecycleStub', () => {
  it('overrides detect, scan and installSteps and records the calls in order', async () => {
    const stub = lifecycleStub('web', { detect: true, scan: { unsupported: ['styled-components'] }, installSteps: () => new Error('x') });
    expect(await stub.detect('/x')).toEqual({ found: true, gaps: [] });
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
    expect(await stub.detect('/x')).toEqual({ found: false, gaps: [] });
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

// Task 3, round 11, row 7: a kill-sweep test that times out must not break the next one. stopAt closes only the stopped
// run's own handles, and releaseStops ends a session a timed-out test left. Every folder and file is a test input.
describe.skipIf(process.platform === 'win32')('stopAt and releaseStops', () => {
  it("closes only the stopped run's handles: one opened outside its scope meanwhile stays open", async () => {
    const inside = tempDir('izzy-ds-in-');
    const outside = tempDir('izzy-ds-out-');
    let other: FileHandle | undefined;
    const r = await stopAt([inside], { n: 2, after: false }, async () => {
      await fsp.open(path.join(inside, 'a'), 'w'); // call 1, the run's own
      other = await fsp.open(path.join(outside, 'b'), 'w'); // outside the scope: another test's
      await fsp.open(path.join(inside, 'c'), 'w'); // call 2: stopped here
    });
    expect(r.stopped).toBe(true);
    expect(other!.fd).toBeGreaterThanOrEqual(0);
    await other!.writeFile('still open'); // never EBADF
    await other!.close();
  });

  it('releaseStops ends a session a timed-out test left: its hooks come out and its handles are closed', async () => {
    const inside = tempDir('izzy-ds-in-');
    const real = fsp.open;
    let own: FileHandle | undefined;
    let go!: () => void;
    const held = new Promise<void>((r) => (go = r));
    const running = stopAt([inside], { n: 99, after: false }, async () => {
      own = await fsp.open(path.join(inside, 'a'), 'w');
      await held; // still going when its test times out
    });
    while (own === undefined) await new Promise((r) => setTimeout(r, 1));
    expect(fsp.open).not.toBe(real);
    await releaseStops();
    expect(fsp.open).toBe(real);
    expect(own.fd).toBe(-1);
    go();
    expect((await running).stopped).toBe(false);
    expect(fsp.open).toBe(real);
  });

  // Task 3, round 12, row 5 (Mo): a session released by releaseStops ends once. When its run then ends, it must not put back
  // what it found over the hooks of a session a later test has started since.
  it("a session ends once: its run ending after releaseStops never undoes a newer session's hooks", async () => {
    const tick = () => new Promise((r) => setTimeout(r, 1));
    const real = fsp.open;
    const one = tempDir('izzy-ds-in-');
    const two = tempDir('izzy-ds-in-');
    let goOne!: () => void;
    let goTwo!: () => void;
    let started = 0;
    const first = stopAt([one], { n: 99, after: false }, async () => {
      started += 1;
      await new Promise<void>((r) => (goOne = r)); // the timed-out test's run, still going
    });
    while (started < 1) await tick();
    await releaseStops(); // that test's afterEach
    const second = stopAt([two], { n: 99, after: false }, async () => {
      started += 1;
      await new Promise<void>((r) => (goTwo = r)); // the next test's run
    });
    while (started < 2) await tick();
    const hooked = fsp.open;
    expect(hooked).not.toBe(real);
    goOne();
    await first;
    expect(fsp.open).toBe(hooked); // the first session's end changed nothing
    goTwo();
    await second;
    expect(fsp.open).toBe(real);
  });
});
