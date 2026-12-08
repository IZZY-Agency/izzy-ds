import type {
  CheckUnitResult,
  Evaluation,
  Finding,
  Gap,
  Scope,
  ScopePolicy,
} from './types.js';

const STRICT: ScopePolicy = { level: 'strict', gaps: [] };

export function evaluate(
  results: CheckUnitResult[],
  policies: Partial<Record<Scope, ScopePolicy>>,
  isBaselined: (f: Finding) => boolean,
  env: { ci: boolean },
): Evaluation {
  const all = [...results];
  const seen = new Set(results.map((r) => r.scope));
  for (const scope of Object.keys(policies) as Scope[]) {
    // `{ web: undefined }` declares no policy for web, the same as leaving the key out.
    if (policies[scope] !== undefined && !seen.has(scope)) {
      all.push({
        unit: `${scope}:none`,
        scope,
        stage: 'source',
        outcome: 'not-run',
        findings: [],
        detail: 'no results',
      });
    }
  }

  const newFindings: Finding[] = [];
  const observed: Finding[] = [];
  const blockingNotRun: CheckUnitResult[] = [];
  const blockingFails: CheckUnitResult[] = [];
  const errors: CheckUnitResult[] = [];
  const skippedLocally: CheckUnitResult[] = [];
  const excused: Gap[] = [];

  for (const r of all) {
    const policy = policies[r.scope] ?? STRICT;
    // The outcome is enforced first: an 'error' unit is an error (exit code 2 wins over 1), a 'not-run' unit is
    // judged as not-run under its policy, and a 'fail' unit without findings blocks outside observe.
    if (r.outcome === 'error') errors.push(r);
    else if (r.outcome === 'not-run') {
      if (r.requires === 'ci-environment' && !env.ci) skippedLocally.push(r);
      else if (policy.level === 'strict') blockingNotRun.push(r);
      else if (policy.level === 'baseline') {
        // a gap in the config excuses the unit; the formatter and --json report it with the gap's reason, so a green
        // check still says what was not run
        const gap = policy.gaps.find((g) => g.unit === r.unit);
        if (gap === undefined) blockingNotRun.push(r);
        else excused.push({ unit: gap.unit, reason: gap.reason });
      }
    } else if (r.outcome === 'fail' && r.findings.length === 0) {
      if (policy.level !== 'observe') blockingFails.push(r);
    }
    // Then its findings, whatever the outcome: they are never dropped, so a 'pass' or 'not-run' unit carrying
    // findings is judged as a fail for them.
    for (const f of r.findings) {
      if (isBaselined(f)) continue;
      if (policy.level === 'observe') observed.push(f);
      else newFindings.push(f);
    }
  }

  const exitCode: 0 | 1 | 2 =
    errors.length > 0
      ? 2
      : newFindings.length > 0 || blockingNotRun.length > 0 || blockingFails.length > 0
        ? 1
        : 0;
  return { exitCode, newFindings, blockingNotRun, blockingFails, errors, observed, skippedLocally, excused };
}
