// Review 1, L09 and L10 (issue #22's budget). Invariant: the budget charges every position the matcher's loops inspect,
// a mismatch and a short-circuited table cell included, so no input does more work than the budget sees, and a lookup
// stops scanning its marker's patterns once the budget is spent. Every pattern, path and repo below is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MATCH_BUDGET, installLockfile, segmentsMatch, type MatchWork } from '../../src/lifecycle/detect.js';
import { tempDir } from '../helpers/temp.js';

describe('L10: every table cell the loop inspects is charged', () => {
  it('a z row that makes the literal rows above it false still charges each of their cells', () => {
    const rel = Array.from({ length: 400 }, () => 'a');
    const pattern = ['**', ...Array.from({ length: 399 }, () => 'a'), 'z', '**'];
    const work: MatchWork = { steps: 0, visits: 0, cells: 0 };
    expect(segmentsMatch(pattern, rel, work)).toBe(false);
    // the table holds the 401 rows between the globstars (and one), 401 positions wide: each inspected is charged
    expect(work.visits).toBeGreaterThanOrEqual(401 * 401);
  });

  it('1,000 such patterns against one lookup budget stop the lookup, never 161 million uncharged cells', () => {
    const rel = Array.from({ length: 400 }, () => 'a');
    const pattern = ['**', ...Array.from({ length: 399 }, () => 'a'), 'z', '**'];
    const work: MatchWork = { steps: 0, visits: 0, budget: MATCH_BUDGET };
    let scanned = 0;
    for (let k = 0; k < 1000 && work.exhausted !== true; k++, scanned++) segmentsMatch(pattern, rel, work);
    expect(work.exhausted).toBe(true);
    expect(scanned).toBeLessThan(1000);
  });
});

describe('L09: a mismatch in the fixed ends is charged, and an exhausted lookup decides nothing', () => {
  it('20,000 `*z/**` patterns against a 255-character segment exhaust the budget', () => {
    const rel = ['a'.repeat(255)];
    const work: MatchWork = { steps: 0, visits: 0, budget: MATCH_BUDGET };
    let k = 0;
    for (; k < 20_000 && work.exhausted !== true; k++) segmentsMatch(['*z', '**'], rel, work);
    expect(work.exhausted).toBe(true);
    // charged work stops within one pattern's worth of the budget
    expect(work.steps + (work.visits ?? 0)).toBeLessThanOrEqual(MATCH_BUDGET + 256 * 256);
  });

  it('a marker repeating `*z/**`, then `**`, is a conflict, not the workspace the final `**` selects', async () => {
    const root = tempDir('izzy-ds-ws-');
    try {
      const dir = 'a'.repeat(255);
      const patterns = [...Array.from({ length: 20_000 }, () => "'*z/**'"), "'**'"];
      fs.writeFileSync(path.join(root, 'pnpm-workspace.yaml'), `packages:\n${patterns.map((p) => `  - ${p}\n`).join('')}`);
      fs.writeFileSync(path.join(root, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
      fs.mkdirSync(path.join(root, dir, 'web'), { recursive: true });
      fs.writeFileSync(path.join(root, dir, 'web', 'package.json'), '{ "name": "web" }\n');
      const out = await installLockfile(root, `${dir}/web`, 'pnpm');
      expect(out).toEqual({ conflict: expect.stringMatching(/has more package patterns than izzy-ds matches against one package/) });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
