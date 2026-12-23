// Codex review of PR #21, finding A1-11: plan.json is repository content, and a deeply nested value in it (even in a
// field the schema doesn't know) reached the recursive forbidden-key walk before any check, which copied the whole
// ancestor path at each level: quadratic work and a RangeError instead of the named invalid-plan error. The plan texts
// here are test inputs.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_JSON_DEPTH, jsonValueProblem, readPlan } from '../../src/lifecycle/plan/plan-file.js';
import { PLAN_PATH, PlanError } from '../../src/lifecycle/plan/types.js';
import { tempDir } from '../helpers/temp.js';
import { limit } from '../helpers/limits.js';

const nested = (depth: number) => `${'['.repeat(depth)}${']'.repeat(depth)}`;

describe('a deeply nested plan.json (A1-11)', () => {
  it('is refused as an invalid plan, naming where it is too deep, in bounded time', async () => {
    const root = fs.realpathSync.native(tempDir('izzy-ds-codex-a-depth-'));
    fs.mkdirSync(path.join(root, '.izzy-ds'));
    fs.writeFileSync(path.join(root, PLAN_PATH), `{"version":1,"unknown":${nested(200_000)}}`);
    const started = Date.now();
    const err = await readPlan(root).catch((e: unknown) => e);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(err).toBeInstanceOf(PlanError);
    expect((err as PlanError).code).toBe('invalid');
    expect((err as PlanError).message).toMatch(/unknown\.0\.0.*: nested deeper than \d+ levels/);
  }, limit(60_000));

  it('still names a forbidden key, and passes a value at the depth limit', () => {
    expect(jsonValueProblem(JSON.parse('{"a":[{"__proto__":1}]}'))).toBe('a.0.__proto__: forbidden key');
    expect(jsonValueProblem(JSON.parse(nested(MAX_JSON_DEPTH)))).toBeNull();
    expect(jsonValueProblem(JSON.parse(nested(MAX_JSON_DEPTH + 1)))).toMatch(/nested deeper than/);
  });
});
