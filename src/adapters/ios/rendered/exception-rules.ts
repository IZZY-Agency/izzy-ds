// Which iOS rendered rules a spec's `rendered-exceptions` may cover (issue #173, design §7.5): Apple's accessibility audit,
// a judge outside the kit that can be wrong on an element. Never what the kit measures or compares itself: a snapshot
// (record the reference again), a target size, a font that isn't registered. A crash, a launch that failed, a missing
// render and a runner that failed are `error` units without a rule, so no exception can name them.
import type { RuleVerdict } from '../../../core/adapter.js';

// The audit types the test kit runs, by the names it gives them (AuditRecorder.swift, auditTypeTable), each with why an
// exception may cover it. Apple documents what a type checks, not how it decides, so a finding can be refuted only by
// evidence of one's own. A type a later iOS adds is reported as `ios/a11y-raw-<n>` and refused: it is named here first.
const AUDIT_TYPES: ReadonlyMap<string, string> = new Map([
  ['contrast', 'it failed a link whose colours pass, and passed the same link with its text 2 pt higher (#160)'],
  ['element-detection', 'whether something drawn needs an element of its own: decoration does not'],
  ['hit-region', 'whether an area is easy to hit; the 44 pt minimum is the kit\'s own ios/target-size, never excepted'],
  ['sufficient-element-description', 'whether a description says enough, which its place on the screen can settle'],
  ['dynamic-type', 'whether text follows the text size, also where a system view manages it'],
  ['text-clipped', 'whether text is cut off, which a picture of the whole text can refute'],
  ['trait', 'whether an element\'s traits fit what it is'],
]);

export function iosExceptionRules(rule: string): RuleVerdict {
  const type = /^ios\/a11y-([^/]+)$/.exec(rule)?.[1];
  if (type === undefined) return { allowed: false, why: "only Apple's accessibility audit, ios/a11y-<type>, can be excepted on ios" };
  return AUDIT_TYPES.has(type) ? { allowed: true } : { allowed: false, why: `${type} is not one of the audit types izzy-ds runs on ios` };
}
