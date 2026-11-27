// Codex re-check 3, S2-7: every JSON value the ownership check compares has passed the depth bound first (parseJson rejects a
// value nested deeper than MAX_JSON_DEPTH): a journaled pin replaced by a deeply nested value gets the normal ownership
// refusal, never a stack overflow while it is serialized. Every package.json, journal and config here is a test input.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyReversal, assertAllowed, loadOwnership, OwnershipError, type Ownership } from '../../src/lifecycle/plan/ownership.js';
import type { Journal, JournalEntry } from '../../src/lifecycle/plan/journal.js';
import type { ApplyStep, Reversal } from '../../src/lifecycle/plan/types.js';
import { testConfig } from '../support/fixtures.js';
import { makeRepo, removeRepo } from '../support/repo.js';

const entry = (id: string, edits: JournalEntry['edits']): JournalEntry => ({
  id: 'sha256:' + id.repeat(64),
  command: 'init',
  phase: 'wire',
  appliedAt: '2026-11-27',
  kitVersion: '0.0.0',
  edits,
  runs: [],
  created: [],
  deleted: [],
  left: {},
});
const pkg = (deps: string | null, extra = '') => (deps === null ? `{\n  "name": "site"${extra}\n}\n` : `{\n  "name": "site"${extra},\n  "devDependencies": {\n${deps}\n  }\n}\n`);
const undo = (before: string, after: string): ApplyStep => ({ kind: 'integrate', path: 'package.json', before, after, description: 'undo (test input)' });

describe('S2-7: a pinned key now holding a deeply nested value', () => {
  let root = '';
  let both: Ownership;
  beforeEach(async () => {
    root = await makeRepo({});
    both = await loadOwnership(root, JSON.stringify(testConfig({ role: 'both' }), null, 2) + '\n');
  });
  afterEach(async () => {
    await removeRepo(root);
  });

  it('is refused as an ownership error', () => {
    const original = pkg(null);
    const atA = pkg('    "izzy-ds": "0.1.0"');
    const initPin: Reversal = { kind: 'json-unset', pointer: ['devDependencies', 'izzy-ds'], value: '0.1.0', created: [['devDependencies']] };
    const journal: Journal = { version: 1, pending: null, entries: [entry('a', [{ path: 'package.json', before: original, after: atA, description: 'pin', reverse: initPin }])] };
    const depth = 100_000;
    const deep = pkg(`    "izzy-ds": ${'['.repeat(depth)}${']'.repeat(depth)}`);
    let thrown: unknown = null;
    try {
      assertAllowed('remove', undo(deep, original), both, journal);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(OwnershipError);
  });
});
