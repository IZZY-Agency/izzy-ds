// Codex review of PR #21, finding A2-13: init pins izzy-ds at A and creates devDependencies; a later pin to B finds the
// container there and records `created: []`. The documented remove undoes B's value with the union of both edits'
// `created`, so a kit-made container goes with it and a team's own one stays. The ownership check must allow exactly
// that edit, and only it. Every package.json, journal and config here is a test input.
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

describe('remove after two pins of the same key (A2-13)', () => {
  let root = '';
  let both: Ownership;
  beforeEach(async () => {
    root = await makeRepo({});
    both = await loadOwnership(root, JSON.stringify(testConfig({ role: 'both' }), null, 2) + '\n');
  });
  afterEach(async () => {
    await removeRepo(root);
  });

  it('allows the union of created with the current value when init created devDependencies', () => {
    const original = pkg(null);
    const atA = pkg('    "izzy-ds": "0.1.0"');
    const atB = pkg('    "izzy-ds": "0.2.0"');
    const initPin: Reversal = { kind: 'json-unset', pointer: ['devDependencies', 'izzy-ds'], value: '0.1.0', created: [['devDependencies']] };
    const laterPin: Reversal = { kind: 'json-unset', pointer: ['devDependencies', 'izzy-ds'], value: '0.2.0', created: [] };
    const journal: Journal = {
      version: 1,
      pending: null,
      entries: [entry('a', [{ path: 'package.json', before: original, after: atA, description: 'pin', reverse: initPin }]), entry('b', [{ path: 'package.json', before: atA, after: atB, description: 'pin', reverse: laterPin }])],
    };
    const removed = applyReversal(atB, { ...laterPin, created: [['devDependencies']] });
    expect(removed).toBe(original);
    expect(() => assertAllowed('remove', undo(atB, removed!), both, journal)).not.toThrow();
    // nothing beyond it: dropping the name too is refused
    expect(() => assertAllowed('remove', undo(atB, '{}\n'), both, journal)).toThrow(OwnershipError);
  });

  it("keeps a team's own empty devDependencies: the union is empty, and removing the container is refused", () => {
    const original = pkg('');
    const atA = pkg('    "izzy-ds": "0.1.0"');
    const atB = pkg('    "izzy-ds": "0.2.0"');
    const initPin: Reversal = { kind: 'json-unset', pointer: ['devDependencies', 'izzy-ds'], value: '0.1.0', created: [] };
    const laterPin: Reversal = { kind: 'json-unset', pointer: ['devDependencies', 'izzy-ds'], value: '0.2.0', created: [] };
    const journal: Journal = {
      version: 1,
      pending: null,
      entries: [entry('a', [{ path: 'package.json', before: original, after: atA, description: 'pin', reverse: initPin }]), entry('b', [{ path: 'package.json', before: atA, after: atB, description: 'pin', reverse: laterPin }])],
    };
    const removed = applyReversal(atB, laterPin);
    expect(removed).not.toBeNull();
    expect(() => assertAllowed('remove', undo(atB, removed!), both, journal)).not.toThrow();
    expect(() => assertAllowed('remove', undo(atB, pkg(null)), both, journal)).toThrow(OwnershipError);
  });
});
