// Codex re-check of PR #21, group a: R1-7 / R4-11 (escaping a long backslash run was quadratic) and R1-13 / R4-16 (the
// whole-file fallback for a create or delete printed a negative hunk start). Every text here is a test input.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parsePatch } from 'diff';
import { escapeShown, MAX_DIFF_EDITS, renderPlanDiff } from '../../src/lifecycle/plan/diff.js';
import type { Plan } from '../../src/lifecycle/plan/types.js';
import { tempDir } from '../helpers/temp.js';
import { limit } from '../helpers/limits.js';

const plan = (steps: Plan['steps']): Plan => ({
  version: 1,
  command: 'sync',
  phase: 'test',
  kitVersion: '0.1.0',
  createdAt: '2026-11-27T10:00:00.000Z',
  packageManager: null,
  packageDir: '.',
  steps,
  conflicts: [],
  hooks: [],
  notes: [],
  next: [],
  base: {},
  digest: 'sha256:' + '0'.repeat(64),
});
const root = () => fs.realpathSync.native(tempDir('izzy-ds-codex2-a-diff-'));

describe('a backslash run is escaped in one pass (R1-7, R4-11)', () => {
  it('doubles a run only before u or an unsafe character', () => {
    expect(escapeShown('\\\\x')).toBe('\\\\x');
    expect(escapeShown('a\\\\')).toBe('a\\\\');
    expect(escapeShown('\\u')).toBe('\\\\u');
    expect(escapeShown('\\\u0001')).toBe('\\\\\\u0001');
    expect(escapeShown(' ')).toBe('\\u2028');
  });
  // The work of a regex can't be counted from JavaScript; the bound is set by size instead. The quadratic version took
  // 866 ms for 32,000 backslashes (Codex's probe), so 2,000,000 would take about an hour; a single pass takes milliseconds.
  it('handles 2,000,000 backslashes before an ordinary character and at the end of a line', () => {
    const run = '\\'.repeat(2_000_000);
    expect(escapeShown(run + 'x')).toBe(run + 'x');
    expect(escapeShown(run)).toBe(run);
    expect(escapeShown(run + 'u')).toBe(run + run + 'u');
  }, limit(30_000));
});

describe('the whole-file fallback prints one-based hunk starts (R1-13, R4-16)', () => {
  const big = Array.from({ length: MAX_DIFF_EDITS + 500 }, (_, i) => `line ${i}`).join('\n') + '\n';
  const headers = (diff: string) => diff.split('\n').filter((l) => l.startsWith('@@'));
  it('a large create', async () => {
    const diff = await renderPlanDiff(root(), plan([{ kind: 'create', path: 'big.md', contents: big, owner: 'generated' }]));
    expect(headers(diff)).toEqual([`@@ -0,0 +1,${MAX_DIFF_EDITS + 500} @@`]);
    expect(parsePatch(diff.slice(diff.indexOf('--- ')))[0]!.hunks[0]!.newStart).toBe(1);
  });
  it('a large delete', async () => {
    const r = root();
    fs.writeFileSync(`${r}/big.md`, big);
    const diff = await renderPlanDiff(r, plan([{ kind: 'delete', path: 'big.md', digest: 'sha256:' + '0'.repeat(64), description: 'test input' }]));
    expect(headers(diff)).toEqual([`@@ -1,${MAX_DIFF_EDITS + 500} +0,0 @@`]);
  });
});
