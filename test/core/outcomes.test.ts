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
    const r = evaluate([unit({ outcome: 'error', detail: 'boom' })], { web: policy('observe') }, never, local);
    expect(r.exitCode).toBe(2);
    expect(r.errors).toHaveLength(1);
  });

  it('new fail at observe → exitCode 0, listed in observed, newFindings []', () => {
    const r = evaluate([failing()], { web: policy('observe') }, never, local);
    expect(r.exitCode).toBe(0);
    expect(r.observed).toHaveLength(1);
    expect(r.newFindings).toEqual([]);
  });

  it('new fail at baseline → exitCode 1', () => {
    const r = evaluate([failing()], { web: policy('baseline') }, never, local);
    expect(r.exitCode).toBe(1);
    expect(r.newFindings).toHaveLength(1);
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
    expect(r.blockingNotRun).toHaveLength(1);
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
    expect(r.blockingNotRun).toHaveLength(1);
  });

  it('scope missing from policies → treated as strict', () => {
    const r = evaluate([failing('ios')], { web: policy('strict') }, never, local);
    expect(r.exitCode).toBe(1);
    expect(r.newFindings).toHaveLength(1);
  });

  it("empty results for a scope present in policies → one synthetic not-run unit '<scope>:none'", () => {
    const strict = evaluate([], { web: policy('strict') }, never, local);
    expect(strict.exitCode).toBe(1);
    expect(strict.blockingNotRun[0]?.unit).toBe('web:none');
    expect(evaluate([], { web: policy('observe') }, never, local).exitCode).toBe(0);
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
    for (const level of ['baseline', 'strict'] as const) {
      const r = evaluate([notRun({ requires: 'ci-environment' })], { web: policy(level) }, never, local);
      expect(r.exitCode).toBe(0);
      expect(r.skippedLocally).toHaveLength(1);
      expect(r.blockingNotRun).toEqual([]);
    }
  });

  it("not-run with requires 'ci-environment' at strict, env.ci true → exitCode 1", () => {
    const r = evaluate([notRun({ requires: 'ci-environment' })], { web: policy('strict') }, never, { ci: true });
    expect(r.exitCode).toBe(1);
    expect(r.skippedLocally).toEqual([]);
  });
});

describe('isCI', () => {
  it("'true', '1' and 'yes' → true; unset, '', '0', 'false' and 'FALSE' → false", () => {
    for (const v of ['true', '1', 'yes']) expect(isCI({ CI: v })).toBe(true);
    for (const v of ['', '0', 'false', 'FALSE']) expect(isCI({ CI: v })).toBe(false);
    expect(isCI({})).toBe(false);
  });
});
