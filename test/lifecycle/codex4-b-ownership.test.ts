// Codex re-check 4, T2-8: the ownership check bounds the depth of every JSON value it compares, and only the depth: a key
// the team has in package.json (here `constructor`, also `prototype` and `__proto__`) never makes the document read as no
// JSON, so the pin's surgical removal still matches after the team edits another field. Every package.json, journal and
// config here is a test input.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyReversal, assertAllowed, loadOwnership, OwnershipError, type Ownership } from '../../src/lifecycle/plan/ownership.js';
import type { Journal, JournalEntry } from '../../src/lifecycle/plan/journal.js';
import type { ApplyStep, Reversal } from '../../src/lifecycle/plan/types.js';
import { testConfig } from '../support/fixtures.js';
import { makeRepo, removeRepo } from '../support/repo.js';

const entry = (edits: JournalEntry['edits']): JournalEntry => ({
  id: 'sha256:' + 'a'.repeat(64),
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
const pkg = (key: string, version: string, pin: boolean) =>
  `{\n  "name": "site",\n  "version": "${version}",\n  "${key}": { "kept": true }${pin ? ',\n  "devDependencies": {\n    "izzy-ds": "0.1.0"\n  }' : ''}\n}\n`;
const undo = (before: string, after: string): ApplyStep => ({ kind: 'integrate', path: 'package.json', before, after, description: 'undo (test input)' });
const initPin: Reversal = { kind: 'json-unset', pointer: ['devDependencies', 'izzy-ds'], value: '0.1.0', created: [['devDependencies']] };

describe('T2-8: a package.json with a key the forbidden-key policy names', () => {
  let root = '';
  let both: Ownership;
  beforeEach(async () => {
    root = await makeRepo({});
    both = await loadOwnership(root, JSON.stringify(testConfig({ role: 'both' }), null, 2) + '\n');
  });
  afterEach(async () => {
    await removeRepo(root);
  });

  for (const key of ['constructor', 'prototype', '__proto__']) {
    it(`keeps "${key}" and still removes the pin after the team edits another field`, () => {
      const journal: Journal = { version: 1, pending: null, entries: [entry([{ path: 'package.json', before: pkg(key, '1.0.0', false), after: pkg(key, '1.0.0', true), description: 'pin', reverse: initPin }])] };
      const edited = pkg(key, '1.1.0', true); // the team bumps its version
      expect(applyReversal(edited, initPin)).toBe(pkg(key, '1.1.0', false));
      expect(() => assertAllowed('remove', undo(edited, pkg(key, '1.1.0', false)), both, journal)).not.toThrow();
    });
  }

  it('a value nested past the bound is still refused as an ownership error', () => {
    const journal: Journal = { version: 1, pending: null, entries: [entry([{ path: 'package.json', before: pkg('x', '1.0.0', false), after: pkg('x', '1.0.0', true), description: 'pin', reverse: initPin }])] };
    const deep = pkg('x', '1.0.0', true).replace('"0.1.0"', `${'['.repeat(100_000)}${']'.repeat(100_000)}`);
    expect(() => assertAllowed('remove', undo(deep, pkg('x', '1.0.0', false)), both, journal)).toThrow(OwnershipError);
  });
});
