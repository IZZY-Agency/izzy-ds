// Codex review of PR #21, findings A1-6 and A1-7: the readable plan diff. A1-6: escaping both sides before comparing them
// erased a real change (U+2028 replaced by the six characters `\u2028`). A1-7: a whole-file replacement of many lines must
// render in bounded time and still show every removed and added line. Every text here is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderPlanDiff } from '../../src/lifecycle/plan/diff.js';
import type { Plan } from '../../src/lifecycle/plan/types.js';
import { tempDir } from '../helpers/temp.js';

const plan = (before: string, after: string): Plan => ({
  version: 1,
  command: 'sync',
  phase: 'test',
  kitVersion: '0.1.0',
  createdAt: '2026-11-27T10:00:00.000Z',
  packageManager: null,
  packageDir: '.',
  steps: [{ kind: 'integrate', path: 'notes.md', before, after, description: 'test input' }],
  conflicts: [],
  hooks: [],
  notes: [],
  next: [],
  base: {},
  digest: 'sha256:' + '0'.repeat(64),
});
const root = () => fs.realpathSync.native(tempDir('izzy-ds-codex-a-diff-'));
const changed = (diff: string) => diff.split('\n').filter((l) => /^[-+](?![-+]{2} )/.test(l));

describe('the plan diff compares the texts, then escapes what it shows (A1-6)', () => {
  const sep = 'a\u2028b\n';
  const literal = 'a\\u2028b\n';
  it('shows U+2028 replaced by the literal text \\u2028', async () => {
    const lines = changed(await renderPlanDiff(root(), plan(sep, literal)));
    expect(lines).toHaveLength(2);
    expect(lines[0]!.slice(1)).not.toBe(lines[1]!.slice(1));
  });
  it('shows the literal text \\u2028 replaced by U+2028', async () => {
    const lines = changed(await renderPlanDiff(root(), plan(literal, sep)));
    expect(lines).toHaveLength(2);
    expect(lines[0]!.slice(1)).not.toBe(lines[1]!.slice(1));
  });
  it('keeps a backslash before an escaped control apart from a literal escape', async () => {
    const lines = changed(await renderPlanDiff(root(), plan('\\\u0001\n', '\\\\u0001\n')));
    expect(lines).toHaveLength(2);
    expect(lines[0]!.slice(1)).not.toBe(lines[1]!.slice(1));
  });
  it('shows a line ending changed from CRLF to LF', async () => {
    const lines = changed(await renderPlanDiff(root(), plan('a\r\nb\n', 'a\nb\n')));
    expect(lines).toEqual(['-a\\u000d', '+a']);
  });
  it('still escapes every control it shows', async () => {
    const diff = await renderPlanDiff(root(), plan('x\n', 'x\u001b[2Jy\u202e\n'));
    expect(diff).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f\u202e]/);
    expect(diff).toContain('\\u001b[2Jy\\u202e');
  });
});

describe('a large whole-file replacement renders in bounded time (A1-7)', () => {
  it('shows every line of 20,000 replaced lines within 10 s', async () => {
    const n = 20_000;
    const before = Array.from({ length: n }, (_, i) => `old line ${i} (test input)`).join('\n') + '\n';
    const after = Array.from({ length: n }, (_, i) => `new line ${i} (test input)`).join('\n') + '\n';
    const started = Date.now();
    const diff = await renderPlanDiff(root(), plan(before, after));
    expect(Date.now() - started).toBeLessThan(10_000);
    const lines = changed(diff);
    expect(lines.filter((l) => l.startsWith('-'))).toHaveLength(n);
    expect(lines.filter((l) => l.startsWith('+'))).toHaveLength(n);
  }, 120_000);
});
