// Codex re-check 3 S1-11. Invariant under test: the stored plan.diff's bytes equal the UTF-8 encoding of the preview
// rendered now, with no decoding between them. A genuine preview holding U+FFFD, its valid sequence (EF BF BD) swapped for
// each single invalid byte that decodes to that same character, is refused. Every file here is a test input.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { finalizePlan } from '../../src/lifecycle/plan/finalize.js';
import { assertDiffOfPlan, writePlan } from '../../src/lifecycle/plan/plan-file.js';
import { PLAN_DIFF_PATH, type ApplyStep } from '../../src/lifecycle/plan/types.js';
import { draft, dropFixture, makeFixture, releaseStops, type Fixture } from './helpers/apply-fixture.js';

let f: Fixture;
beforeEach(async () => {
  f = await makeFixture();
});
afterEach(async () => {
  await releaseStops();
  await dropFixture(f);
});

describe('plan.diff is compared as bytes (S1-11)', () => {
  it('a malformed byte that decodes to the U+FFFD the preview shows is refused; the genuine bytes pass', async () => {
    const create: ApplyStep = { kind: 'create', path: 'docs/a.md', contents: 'one � two\n', owner: 'project' };
    const plan = await finalizePlan(f.root, draft('init', [create]), undefined, f.env);
    await recordPlan(f.root, plan, f.env);
    await writePlan(f.root, plan, f.env);
    const file = path.join(f.root, PLAN_DIFF_PATH);
    const genuine = readFileSync(file);
    const at = genuine.indexOf(Buffer.from([0xef, 0xbf, 0xbd]));
    expect(at).toBeGreaterThan(0);
    await expect(assertDiffOfPlan(f.root, plan)).resolves.toBeUndefined();
    for (const bad of [0xff, 0xfe, 0x80, 0xbf]) {
      const forged = Buffer.concat([genuine.subarray(0, at), Buffer.from([bad]), genuine.subarray(at + 3)]);
      expect(forged.toString('utf8')).toBe(genuine.toString('utf8')); // the text the old check compared is identical
      writeFileSync(file, forged);
      await expect(assertDiffOfPlan(f.root, plan)).rejects.toMatchObject({ code: 'stale' });
    }
    writeFileSync(file, genuine);
    await expect(assertDiffOfPlan(f.root, plan)).resolves.toBeUndefined();
  });
});
