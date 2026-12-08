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

  // the excused list: the units a gap excused, each with the gap's reason, in every scope that has gaps (ruling 2026-12-02)
  it.each(['core', 'web', 'ios', 'android'] as const)('not-run at baseline listed in gaps → excused with the gap reason (%s)', (scope) => {
    const u = notRun({ unit: `${scope}:rendered:setup`, scope, stage: 'rendered' });
    const r = evaluate([u], { [scope]: policy('baseline', [{ unit: u.unit, reason: 'nothing to render with' }]) }, never, local);
    expect(r.exitCode).toBe(0);
    expect(r.excused).toEqual([{ unit: u.unit, reason: 'nothing to render with' }]);
    expect(r.blockingNotRun).toEqual([]);
  });

  it('excuses nothing unless a baseline gap excused a not-run unit', () => {
    const gaps = [{ unit: 'web:source:src/a.css', reason: 'r' }];
    expect(evaluate([notRun()], { web: policy('baseline') }, never, local).excused).toEqual([]); // blocking, not excused
    expect(evaluate([notRun()], { web: policy('strict', gaps) }, never, local).excused).toEqual([]);
    expect(evaluate([notRun()], { web: policy('observe', gaps) }, never, local).excused).toEqual([]);
    expect(evaluate([unit()], { web: policy('baseline', gaps) }, never, local).excused).toEqual([]); // it ran
    expect(evaluate([notRun({ requires: 'ci-environment' })], { web: policy('baseline', gaps) }, never, local).excused).toEqual([]); // ci-only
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
    expect(observe).toEqual({ exitCode: 0, newFindings: [], blockingNotRun: [], blockingFails: [], errors: [], observed: [], skippedLocally: [], excused: [] });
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

  it('fail with no findings at baseline → exitCode 1, newFindings [], listed in blockingFails', () => {
    const u = unit({ outcome: 'fail', detail: 'renderer crashed' });
    const r = evaluate([u], { web: policy('baseline') }, never, local);
    expect(r).toEqual({ exitCode: 1, newFindings: [], blockingNotRun: [], blockingFails: [u], errors: [], observed: [], skippedLocally: [], excused: [] });
  });

  it('fail with no findings: blocks and is listed at strict, neither at observe', () => {
    const u = unit({ outcome: 'fail' });
    const none = { newFindings: [], blockingNotRun: [], errors: [], observed: [], skippedLocally: [], excused: [] };
    expect(evaluate([u], { web: policy('strict') }, never, local)).toEqual({ exitCode: 1, blockingFails: [u], ...none });
    expect(evaluate([u], { web: policy('observe') }, never, local)).toEqual({ exitCode: 0, blockingFails: [], ...none });
  });

  it('a pass unit that carries findings is judged as fail for its findings: they are never dropped', () => {
    const none = { blockingNotRun: [], blockingFails: [], errors: [], skippedLocally: [], excused: [] };
    const pass = unit({ outcome: 'pass', findings: [finding()] });
    expect(evaluate([pass], { web: policy('strict') }, never, local)).toEqual({ exitCode: 1, newFindings: [finding()], observed: [], ...none });
    expect(evaluate([pass], { web: policy('observe') }, never, local)).toEqual({ exitCode: 0, newFindings: [], observed: [finding()], ...none });
    expect(evaluate([pass], { web: policy('strict') }, () => true, local)).toEqual({ exitCode: 0, newFindings: [], observed: [], ...none });
  });

  it('a not-run unit that carries findings is still enforced as not-run, and its findings are judged too', () => {
    // a ci-environment unit run locally is skipped as not-run; its findings still block
    const nr = notRun({ findings: [finding()], requires: 'ci-environment' });
    expect(evaluate([nr], { web: policy('baseline') }, never, local)).toEqual({
      exitCode: 1, newFindings: [finding()], blockingNotRun: [], blockingFails: [], errors: [], observed: [], skippedLocally: [nr], excused: [],
    });
    // the reported input: its findings are all baselined, and the unit still blocks as not-run
    const u = notRun({ findings: [finding()] });
    const baselined = () => true;
    const none = { newFindings: [], blockingFails: [], errors: [], observed: [], skippedLocally: [], excused: [] };
    expect(evaluate([u], { web: policy('strict') }, baselined, local)).toEqual({ exitCode: 1, blockingNotRun: [u], ...none });
    expect(evaluate([u], { web: policy('baseline') }, baselined, local)).toEqual({ exitCode: 1, blockingNotRun: [u], ...none });
    const gaps = [{ unit: u.unit, reason: 'r' }];
    expect(evaluate([u], { web: policy('baseline', gaps) }, baselined, local)).toEqual({ exitCode: 0, blockingNotRun: [], ...none, excused: gaps });
    expect(evaluate([u], { web: policy('observe') }, baselined, local)).toEqual({ exitCode: 0, blockingNotRun: [], ...none });
    // not baselined: both at once
    expect(evaluate([u], { web: policy('strict') }, never, local)).toEqual({ exitCode: 1, blockingNotRun: [u], ...none, newFindings: [finding()] });
  });

  it('an error unit that carries findings stays an error (exitCode 2), and its findings are judged too', () => {
    const u = unit({ outcome: 'error', detail: 'boom', findings: [finding()] });
    expect(evaluate([u], { web: policy('strict') }, never, local)).toEqual({
      exitCode: 2, newFindings: [finding()], blockingNotRun: [], blockingFails: [], errors: [u], observed: [], skippedLocally: [], excused: [],
    });
    expect(evaluate([u], { web: policy('observe') }, never, local)).toEqual({
      exitCode: 2, newFindings: [], blockingNotRun: [], blockingFails: [], errors: [u], observed: [finding()], skippedLocally: [], excused: [],
    });
  });

  it("not-run with requires 'ci-environment', env.ci false → exitCode 0 and listed in skippedLocally", () => {
    const u = notRun({ requires: 'ci-environment' });
    for (const level of ['observe', 'baseline', 'strict'] as const) {
      const r = evaluate([u], { web: policy(level) }, never, local);
      expect(r, level).toEqual({ exitCode: 0, newFindings: [], blockingNotRun: [], blockingFails: [], errors: [], observed: [], skippedLocally: [u], excused: [] });
    }
  });

  it('a policies key whose value is undefined is skipped: no synthetic unit, nothing blocks', () => {
    const r = evaluate([], { web: undefined, ios: policy('observe') }, never, local);
    expect(r).toEqual({ exitCode: 0, newFindings: [], blockingNotRun: [], blockingFails: [], errors: [], observed: [], skippedLocally: [], excused: [] });
  });

  it("not-run with requires 'ci-environment' at strict, env.ci true → exitCode 1", () => {
    const u = notRun({ requires: 'ci-environment' });
    const r = evaluate([u], { web: policy('strict') }, never, { ci: true });
    expect(r.exitCode).toBe(1);
    expect(r.skippedLocally).toEqual([]);
    expect(r.blockingNotRun).toEqual([u]);
    // in CI the normal level rules apply: observe never blocks, baseline blocks unless the unit is a gap
    const none = { newFindings: [], blockingFails: [], errors: [], observed: [], skippedLocally: [], excused: [] };
    expect(evaluate([u], { web: policy('observe') }, never, { ci: true })).toEqual({ exitCode: 0, blockingNotRun: [], ...none });
    expect(evaluate([u], { web: policy('baseline') }, never, { ci: true })).toEqual({ exitCode: 1, blockingNotRun: [u], ...none });
    const gaps = [{ unit: u.unit, reason: 'r' }];
    expect(evaluate([u], { web: policy('baseline', gaps) }, never, { ci: true })).toEqual({ exitCode: 0, blockingNotRun: [], ...none, excused: gaps });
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
