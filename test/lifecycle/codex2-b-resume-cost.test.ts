// Codex re-check R1-12, R2-9, R3-12: resuming a many-file sync stopped near its end checks each path against its own
// history; the work is counted (reads of each step's path), not timed: linear in the steps, where the old check read every
// completed step for every path. Every file and digest below is a test input.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';
import { assertResumable, type Expected } from '../../src/lifecycle/plan/apply.js';
import type { Plan } from '../../src/lifecycle/plan/types.js';
import { tempDir } from '../helpers/temp.js';

let root = '';
const MAX = 4000;
beforeAll(() => {
  root = tempDir('izzy-ds-resume-cost-');
  mkdirSync(path.join(root, 'docs'));
  for (let i = 0; i < MAX; i++) writeFileSync(path.join(root, 'docs', `f${i}.md`), `after ${i}\n`);
}, 120_000);
afterAll(() => rmSync(root, { recursive: true, force: true }), 120_000);

// n one-step paths, all but the last done, each file holding its step's result; returns how often a step's path was read
async function pathReads(n: number): Promise<number> {
  let reads = 0;
  const base: Record<string, string> = {};
  const expected: Expected[] = [];
  for (let i = 0; i < n; i++) {
    const p = `docs/f${i}.md`;
    base[p] = sha256(`before ${i}\n`);
    const e = { before: Buffer.from(`before ${i}\n`), after: Buffer.from(`after ${i}\n`) } as Omit<Expected, 'path'>;
    expected.push(
      Object.defineProperty(e, 'path', {
        enumerable: true,
        get: () => {
          reads++;
          return p;
        },
      }) as Expected,
    );
  }
  const done = Array.from({ length: n - 1 }, (_, i) => i);
  const plan = { base, steps: [] } as unknown as Plan; // test input: assertResumable reads only base and step kinds
  const record = { id: `sha256:${'0'.repeat(64)}`, startedAt: '2026-11-27T00:00:00.000Z', backups: {}, base } as Parameters<typeof assertResumable>[4];
  await assertResumable(root, plan, expected, done, record);
  return reads;
}

describe('R1-12, R2-9, R3-12: resume validation is linear', { timeout: 120_000 }, () => {
  it('reads each step once, whatever the number of files', async () => {
    const small = await pathReads(MAX / 4);
    const large = await pathReads(MAX);
    expect(small).toBe(MAX / 4);
    expect(large).toBe(MAX);
  });
});
