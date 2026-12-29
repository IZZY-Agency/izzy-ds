import type { UnjudgedItems } from './unjudged.js';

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
    // What a spec's exception calls this element, where `element` could be another one's on the next run: the one name
    // that is its alone in what was judged, or why it has none (then only `elements: all` covers it). Absent: `element`.
    exceptable?: { name: string } | { refused: string };
    // The name `element` had before its adapter put the number of a like-named element behind it: `row` where `element` is
    // `row (2)`. Absent: `element` is as the element is called, whatever it ends in.
    numbered?: string;
    // Why nobody knows which element of that name it is, when the adapter could not tell: `element` is then only what to
    // print, and no baseline entry holds or accepts the finding, as its id is another element's too.
    unplaced?: string;
  };
  // an inline suppression was observed here, or (rendered findings) a spec's reasoned exception covers it (issue #160)
  suppression?: { marker: string; reason?: string; exception?: { file: string; index: number; evidence: string[] } };
}

export interface CheckUnitResult {
  unit: string; // stable id, e.g. 'web:source:src/a.css' or 'ios:rendered:Button/disabled@izzy,dark,rtl,largest,en'
  scope: Scope;
  stage: Stage;
  outcome: OutcomeKind;
  // A 'fail' unit fails by its findings alone. A 'not-run' or 'error' unit that also has findings keeps its outcome, never
  // 'fail' (splitSuppressions says why); evaluate() judges the findings of any unit, and its outcome too.
  findings: Finding[];
  detail?: string; // why 'error' or 'not-run'
  advice?: string; // a sentence for a person, when a passing or failing unit asks for something besides its findings; formatHuman prints it for both
  // what its checks left unjudged for a doubt of the measurement, by rule and reason (issue #324): the outcome and the
  // findings say nothing of it. Absent: nothing was
  unjudged?: UnjudgedItems[];
  // a step of its checks was left out in this run, in whole or for an element: it passes or fails for the rest, and is never stored (check/cache.ts), so
  // the next run measures it again (issue #318)
  partial?: true;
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
