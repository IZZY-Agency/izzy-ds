// Issue #22 (U1-8, U2-5, U3-5, U4-5). Invariant: the workspace matcher's work is counted in states visited (one per
// (pattern position, path position) pair the matcher looks at), not only in characters compared and cells allocated, and
// is bounded: a pattern with no globstar costs at most one aligned pass over the path, fixed segments before the first
// and after the last globstar are matched aligned before any state exists, and one lookup's work across a marker's
// patterns has a budget, past which detection says it can't decide. Every pattern, path and repo below is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MATCH_BUDGET, installLockfile, segmentsMatch } from '../../src/lifecycle/detect.js';
import { tempDir } from '../helpers/temp.js';

const deep = Array.from({ length: 400 }, (_, i) => `d${i}`);
const visitsOf = (patterns: readonly (readonly string[])[], rel: readonly string[]) => {
  const work = { steps: 0, cells: 0, visits: 0 };
  for (const p of patterns) segmentsMatch(p, rel, work);
  return work;
};

describe('a pattern with no globstar is one aligned pass (U1-8, U2-5, U4-5)', () => {
  it('1,000 400-segment literal patterns failing at their first segment visit one state each', () => {
    const patterns = Array.from({ length: 1000 }, (_, k) => [`x${k}`, ...deep.slice(1)]);
    const work = visitsOf(patterns, deep);
    expect(work.visits).toBeLessThanOrEqual(1000);
    expect(work.cells).toBe(0);
  });

  it('a 400-segment literal pattern differing in its last segment visits each path segment once', () => {
    const work = visitsOf([[...deep.slice(0, -1), 'never']], deep);
    expect(work.visits).toBeLessThanOrEqual(deep.length);
  });

  it('a pattern of another length than the path visits nothing', () => {
    expect(visitsOf([deep.slice(1)], deep).visits).toBe(0);
  });
});

describe('fixed segments around the globstars are matched aligned first (U3-5, U4-5)', () => {
  it('1,000 patterns whose last fixed segment fails visit one state each', () => {
    const patterns = Array.from({ length: 1000 }, (_, k) => ['**', ...Array.from({ length: 199 }, () => ['*', '**']).flat(), `never${k}`]);
    const work = visitsOf(patterns, deep);
    expect(work.visits).toBeLessThanOrEqual(1000);
    expect(work.cells).toBe(0);
  });

  it('a fixed prefix that fails stops before the globstar', () => {
    expect(visitsOf([['never', '**', 'd399']], deep).visits).toBe(1);
  });
});

describe("one lookup's work has a budget (U3-5)", () => {
  it('segmentsMatch stops once the work passes the budget it is given, and says so', () => {
    const pattern = ['**', ...Array.from({ length: 399 }, () => ['*', '**']).flat(), 'never', '**'];
    const work = { steps: 0, visits: 0, budget: 10_000, exhausted: false };
    expect(segmentsMatch(pattern, deep, work)).toBe(false);
    expect(work.exhausted).toBe(true);
    expect(work.visits + work.steps).toBeLessThanOrEqual(10_000 + 2 * (deep.length + 1));
  });

  it("a marker whose patterns cost more than the budget for one package is a conflict, never a guess", async () => {
    const root = tempDir('izzy-ds-ws-');
    try {
      // a 300-deep package (short segments keep the path under every OS's limit) and a pnpm workspace whose patterns each
      // need the matcher's table between their globstars
      const rel = Array.from({ length: 300 }, () => 'a');
      const each = 8 * 301; // the states one pattern below visits at least
      const count = Math.ceil(MATCH_BUDGET / each) + 10;
      const patterns = Array.from({ length: count }, (_, k) => `'**/q${k}/a/a/a/a/a/a/**'`);
      fs.writeFileSync(path.join(root, 'pnpm-workspace.yaml'), `packages:\n${patterns.map((p) => `  - ${p}\n`).join('')}`);
      fs.writeFileSync(path.join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
      fs.mkdirSync(path.join(root, ...rel), { recursive: true });
      fs.writeFileSync(path.join(root, ...rel, 'package.json'), '{ "name": "deep" }\n');
      const out = await installLockfile(root, rel.join('/'), 'pnpm');
      expect(out).toEqual({ conflict: expect.stringMatching(/pnpm-workspace\.yaml has more package patterns than izzy-ds matches against one package/) });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('the trimmed matcher answers as the plain definition does', () => {
  // the definition, recursive (test-only: exponential at worst, fine on these small inputs)
  const seg = (p: string, n: string): boolean => new RegExp(`^${p.split('*').map((x) => x.replace(/[.+^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`).test(n);
  const ref = (p: readonly string[], r: readonly string[]): boolean =>
    p.length === 0 ? r.length === 0 : p[0] === '**' ? ref(p.slice(1), r) || (r.length > 0 && ref(p, r.slice(1))) : r.length > 0 && seg(p[0]!, r[0]!) && ref(p.slice(1), r.slice(1));
  it('on 20,000 small patterns and paths drawn from a fixed seed', () => {
    let state = 22; // a fixed seed: the same inputs every run
    const rand = (n: number) => ((state = (state * 1103515245 + 12345) % 2 ** 31), state % n);
    const pieces = ['**', '*', 'a', 'b', 'a*', '*b', 'ab'];
    const names = ['a', 'b', 'ab', 'ba', 'abb'];
    for (let k = 0; k < 20_000; k++) {
      const p = Array.from({ length: 1 + rand(6) }, () => pieces[rand(pieces.length)]!);
      const r = Array.from({ length: 1 + rand(6) }, () => names[rand(names.length)]!);
      expect(segmentsMatch(p, r), `${p.join('/')} ~ ${r.join('/')}`).toBe(ref(p, r));
    }
  });
});
