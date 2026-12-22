export type Platform = 'web' | 'ios' | 'android';
export type Scope = 'core' | Platform; // 'core' = freshness, spec integrity, token tests
export type Level = 'observe' | 'baseline' | 'strict';
export type Tier = 'edit' | 'pr' | 'nightly';
export type OutcomeKind = 'pass' | 'fail' | 'error' | 'not-run';
export type Stage = 'freshness' | 'spec' | 'source' | 'rendered';
/** Every stage, in run order: the one list (check/run.ts re-exports it; the Android CI workflow derives its source-only
 * step from it, which can't import check/run.ts without an import cycle through the adapters). */
export const ALL_STAGES: readonly Stage[] = ['freshness', 'spec', 'source', 'rendered'];

export interface RenderConfig {
  brand: string;
  appearance: string;
  direction: 'ltr' | 'rtl';
  textSize: 'default' | 'largest';
  locale: string;
}

export interface Finding {
  rule: string; // '<scope>/<rule-id>', e.g. 'web/registry-only'
  scope: Scope;
  stage: Stage;
  message: string;
  file?: string; // repo-relative POSIX
  line?: number;
  symbol?: string; // enclosing function/selector, for identity
  snippet?: string; // raw offending text; normalised later by the baseline
  render?: {
    component: string;
    state: string;
    config: RenderConfig;
    element?: string;
    check?: string; // which rendered check produced it ('a11y', 'targets', 'snapshot', 'pseudo', …)
  };
  suppression?: { marker: string; reason?: string }; // an inline suppression was observed here
}

export interface CheckUnitResult {
  unit: string; // stable id, e.g. 'web:source:src/a.css' or 'ios:rendered:Button/disabled@izzy,dark,rtl,largest,en'
  scope: Scope;
  stage: Stage;
  outcome: OutcomeKind;
  findings: Finding[]; // non-empty only when outcome === 'fail'; evaluate() judges findings on any unit, and its outcome too
  detail?: string; // why 'error' or 'not-run'
  // 'ci-environment': can only run faithfully in the pinned CI image. 'build': needs a build of the project, and this run
  // starts none (AdapterContext.readOnly). 'temp-folder': this run keeps a tool's files in the system temp folder, whose
  // path the tool can't be given. Only a `not-run` unit of a read-only run has one of the last two, so no stored report does
  requires?: 'ci-environment' | 'build' | 'temp-folder';
}

export interface Gap {
  unit: string;
  reason: string;
}
export interface ScopePolicy {
  level: Level;
  gaps: Gap[];
}

export interface Evaluation {
  exitCode: 0 | 1 | 2;
  newFindings: Finding[]; // failing findings not covered by the baseline, outside 'observe' scopes
  blockingNotRun: CheckUnitResult[];
  blockingFails: CheckUnitResult[]; // 'fail' units with no findings, outside 'observe' scopes: they block with nothing else to show
  errors: CheckUnitResult[];
  observed: Finding[]; // new findings in 'observe' scopes (reported, not blocking)
  skippedLocally: CheckUnitResult[]; // not-run units with requires 'ci-environment' outside CI
  excused: Gap[]; // not-run units a gap excused at 'baseline', each with the gap's reason: reported, never blocking
}
