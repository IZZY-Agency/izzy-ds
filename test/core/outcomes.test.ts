import { describe, expect, it } from 'vitest';
import { evaluate } from '../../src/core/outcomes.js';
import { isCI } from '../../src/core/env.js';
import type {
  CheckUnitResult,
  Finding,
  Level,
  Scope,
  ScopePolicy,
} from '../../src/core/types.js';

const finding = (scope: Scope = 'web', rule = 'web/registry-only'): Finding => ({
  rule,
  scope,
  stage: 'source',
  message: 'm',
  file: 'src/a.css',
  line: 1,
});
const unit = (over: Partial<CheckUnitResult> = {}): CheckUnitResult => ({
  unit: 'web:source:src/a.css',
  scope: 'web',
  stage: 'source',
  outcome: 'pass',
  findings: [],
  ...over,
});
const failing = (scope: Scope = 'web'): CheckUnitResult =>
  unit({ scope, outcome: 'fail', findings: [finding(scope)] });
const notRun = (over: Partial<CheckUnitResult> = {}): CheckUnitResult =>
  unit({ outcome: 'not-run', detail: 'skipped', ...over });
const policy = (level: Level, gaps: ScopePolicy['gaps'] = []): ScopePolicy => ({ level, gaps });
const never = () => false;
const local = { ci: false };

describe('evaluate', () => {
  it('error in any scope → exitCode 2, even at observe', () => {
    const u = unit({ outcome: 'error', detail: 'boom' });
    const r = evaluate([u], { web: policy('observe') }, never, local);
    expect(r.exitCode).toBe(2);
    expect(r.errors).toEqual([u]);
  });

  it('new fail at observe → exitCode 0, listed in observed, newFindings []', () => {
    const r = evaluate([failing()], { web: policy('observe') }, never, local);
    expect(r.exitCode).toBe(0);
    expect(r.observed).toEqual([finding()]);
    expect(r.newFindings).toEqual([]);
  });

  it('new fail at baseline → exitCode 1', () => {
    const r = evaluate([failing()], { web: policy('baseline') }, never, local);
    expect(r.exitCode).toBe(1);
    expect(r.newFindings).toEqual([finding()]);
  });

  it('baselined fail at strict → exitCode 0', () => {
    const r = evaluate([failing()], { web: policy('strict') }, () => true, local);
    expect(r.exitCode).toBe(0);
    expect(r.newFindings).toEqual([]);
  });

  it('not-run at observe → exitCode 0', () => {
    expect(evaluate([notRun()], { web: policy('observe') }, never, local).exitCode).toBe(0);
  });

  it('not-run at baseline listed in gaps → exitCode 0', () => {
    const gaps = [{ unit: 'web:source:src/a.css', reason: 'r' }];
    const r = evaluate([notRun()], { web: policy('baseline', gaps) }, never, local);
    expect(r.exitCode).toBe(0);
    expect(r.blockingNotRun).toEqual([]);
  });

  it('not-run at baseline not in gaps → exitCode 1 and listed in blockingNotRun', () => {
    const r = evaluate([notRun()], { web: policy('baseline') }, never, local);
    expect(r.exitCode).toBe(1);
    expect(r.blockingNotRun).toEqual([notRun()]);
  });

  it('a gap covers only its exact unit', () => {
    const gaps = [{ unit: 'web:source', reason: 'r' }];
    const r = evaluate([notRun()], { web: policy('baseline', gaps) }, never, local);
    expect(r.exitCode).toBe(1);
  });

  it('not-run at strict even if listed in gaps → exitCode 1', () => {
    const gaps = [{ unit: 'web:source:src/a.css', reason: 'r' }];
    const r = evaluate([notRun()], { web: policy('strict', gaps) }, never, local);
    expect(r.exitCode).toBe(1);
    expect(r.blockingNotRun).toEqual([notRun()]);
  });

  it('scope missing from policies → treated as strict', () => {
    const r = evaluate([failing('ios')], { web: policy('strict') }, never, local);
    expect(r.exitCode).toBe(1);
    expect(r.newFindings).toEqual([finding('ios')]);
  });

  it("empty results for a scope present in policies → one synthetic not-run unit '<scope>:none'", () => {
    const strict = evaluate([], { web: policy('strict') }, never, local);
    expect(strict.exitCode).toBe(1);
    expect(strict.blockingNotRun).toEqual([
      { unit: 'web:none', scope: 'web', stage: 'source', outcome: 'not-run', findings: [], detail: 'no results' },
    ]);
    const observe = evaluate([], { web: policy('observe') }, never, local);
    expect(observe).toEqual({ exitCode: 0, newFindings: [], blockingNotRun: [], errors: [], observed: [], skippedLocally: [] });
  });

  it('error wins over fail when both present → exitCode 2', () => {
    const r = evaluate(
      [failing(), unit({ unit: 'web:source:b', outcome: 'error', detail: 'x' })],
      { web: policy('strict') },
      never,
      local,
    );
    expect(r.exitCode).toBe(2);
  });

  it('fail with no findings at baseline → exitCode 1, newFindings []', () => {
    const r = evaluate([unit({ outcome: 'fail' })], { web: policy('baseline') }, never, local);
    expect(r.exitCode).toBe(1);
    expect(r.newFindings).toEqual([]);
  });

  it("not-run with requires 'ci-environment', env.ci false → exitCode 0 and listed in skippedLocally", () => {
    const u = notRun({ requires: 'ci-environment' });
    for (const level of ['observe', 'baseline', 'strict'] as const) {
      const r = evaluate([u], { web: policy(level) }, never, local);
      expect(r, level).toEqual({ exitCode: 0, newFindings: [], blockingNotRun: [], errors: [], observed: [], skippedLocally: [u] });
    }
  });

  it('a policies key whose value is undefined is skipped: no synthetic unit, nothing blocks', () => {
    const r = evaluate([], { web: undefined, ios: policy('observe') }, never, local);
    expect(r).toEqual({ exitCode: 0, newFindings: [], blockingNotRun: [], errors: [], observed: [], skippedLocally: [] });
  });

  it("not-run with requires 'ci-environment' at strict, env.ci true → exitCode 1", () => {
    const u = notRun({ requires: 'ci-environment' });
    const r = evaluate([u], { web: policy('strict') }, never, { ci: true });
    expect(r.exitCode).toBe(1);
    expect(r.skippedLocally).toEqual([]);
    expect(r.blockingNotRun).toEqual([u]);
    // in CI the normal level rules apply: observe never blocks, baseline blocks unless the unit is a gap
    const none = { newFindings: [], errors: [], observed: [], skippedLocally: [] };
    expect(evaluate([u], { web: policy('observe') }, never, { ci: true })).toEqual({ exitCode: 0, blockingNotRun: [], ...none });
    expect(evaluate([u], { web: policy('baseline') }, never, { ci: true })).toEqual({ exitCode: 1, blockingNotRun: [u], ...none });
    const gaps = [{ unit: u.unit, reason: 'r' }];
    expect(evaluate([u], { web: policy('baseline', gaps) }, never, { ci: true })).toEqual({ exitCode: 0, blockingNotRun: [], ...none });
  });
});

describe('isCI', () => {
  it("'true', '1' and 'yes' → true; unset, '', '0', 'false' and 'FALSE' → false", () => {
    for (const v of ['true', '1', 'yes']) expect(isCI({ CI: v })).toBe(true);
    for (const v of ['', '0', 'false', 'FALSE']) expect(isCI({ CI: v })).toBe(false);
    expect(isCI({})).toBe(false);
  });

  it("only exactly '', '0' or 'false' (any case) counts as unset: padded values such as ' ' and ' false ' are CI", () => {
    // test inputs: whitespace-padded values, compared as written (no trimming)
    for (const v of [' ', ' false ', 'false ', ' 0', '0\n', '\t']) expect(isCI({ CI: v }), JSON.stringify(v)).toBe(true);
  });
});
