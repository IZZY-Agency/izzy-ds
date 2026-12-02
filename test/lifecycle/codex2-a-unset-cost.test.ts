// Codex re-check of PR #21, R2-11: the A2-13 union grouped a pointer's pins by copying the whole group for every edit, and
// tried every recorded reversal against the text, so a long pin history cost quadratic work. The work is counted here as
// JSON.parse calls (each reversal tried parses the text): it must not grow with the number of pins. Every package.json,
// journal and config here is a test input.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyReversal, assertAllowed, loadOwnership, OwnershipError, type Ownership } from '../../src/lifecycle/plan/ownership.js';
import type { Journal, JournalEntry } from '../../src/lifecycle/plan/journal.js';
import type { ApplyStep, Reversal } from '../../src/lifecycle/plan/types.js';
import { testConfig } from '../support/fixtures.js';
import { makeRepo, removeRepo } from '../support/repo.js';

const entry = (n: number, edits: JournalEntry['edits']): JournalEntry => ({
  id: 'sha256:' + n.toString(16).padStart(64, '0'),
  command: n === 0 ? 'init' : 'update',
  phase: 'wire',
  appliedAt: '2026-11-27',
  kitVersion: '0.0.0',
  edits,
  runs: [],
  created: [],
  deleted: [],
  left: {},
});
const pkg = (deps: string | null) => (deps === null ? `{\n  "name": "site"\n}\n` : `{\n  "name": "site",\n  "devDependencies": {\n${deps}\n  }\n}\n`);
const at = (v: string) => pkg(`    "izzy-ds": "${v}"`);
const version = (i: number) => `0.${i}.0`;
const undo = (before: string, after: string): ApplyStep => ({ kind: 'integrate', path: 'package.json', before, after, description: 'undo (test input)' });

function history(pins: number): Journal {
  const entries: JournalEntry[] = [];
  for (let i = 0; i < pins; i++) {
    const reverse: Reversal = { kind: 'json-unset', pointer: ['devDependencies', 'izzy-ds'], value: version(i), created: i === 0 ? [['devDependencies']] : [] };
    entries.push(entry(i, [{ path: 'package.json', before: i === 0 ? pkg(null) : at(version(i - 1)), after: at(version(i)), description: 'pin', reverse }]));
  }
  return { version: 1, pending: null, entries };
}

describe('a long pin history is checked in work that does not grow with it (R2-11)', () => {
  let root = '';
  let own: Ownership;
  beforeEach(async () => {
    root = await makeRepo({});
    own = await loadOwnership(root, JSON.stringify(testConfig({ role: 'both' }), null, 2) + '\n');
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await removeRepo(root);
  });

  const parses = (pins: number, step: ApplyStep, allowed: boolean): number => {
    const journal = history(pins);
    const spy = vi.spyOn(JSON, 'parse');
    if (allowed) expect(() => assertAllowed('remove', step, own, journal)).not.toThrow();
    else expect(() => assertAllowed('remove', step, own, journal)).toThrow(OwnershipError);
    const n = spy.mock.calls.length;
    spy.mockRestore();
    return n;
  };

  it('allows the union undo with as many parses for 2,000 pins as for 2', () => {
    const current = (pins: number) => at(version(pins - 1));
    const removed = (pins: number) => applyReversal(current(pins), { kind: 'json-unset', pointer: ['devDependencies', 'izzy-ds'], value: version(pins - 1), created: [['devDependencies']] })!;
    expect(removed(2)).toBe(pkg(null));
    const few = parses(2, undo(current(2), removed(2)), true);
    const many = parses(2000, undo(current(2000), removed(2000)), true);
    expect(many).toBe(few);
  });

  it('refuses an edit beyond the undo with as many parses for 2,000 pins as for 2', () => {
    const few = parses(2, undo(at(version(1)), '{}\n'), false);
    const many = parses(2000, undo(at(version(1999)), '{}\n'), false);
    expect(many).toBe(few);
  });
});
