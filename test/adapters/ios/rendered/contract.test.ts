// The run plan TS writes and the report the Swift runner writes are fixed by native/ios/IzzyDSTestKit (Task 7): its
// Fixtures/run-plan.json (bytes) and Fixtures/run-report.json (parsed).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { expectedCanvas, launchArguments, PSEUDO_RTL } from '../../../../src/adapters/ios/rendered/matrix.js';
import {
  encodeRunPlan, runPlanSchema, runReportSchema, SNAPSHOT_PERCEPTUAL_PRECISION, SNAPSHOT_PRECISION, type RunPlan,
} from '../../../../src/adapters/ios/rendered/run-plan.js';
import type { RenderConfig } from '../../../../src/core/types.js';

const FIXTURES = 'native/ios/IzzyDSTestKit/Tests/IzzyDSTestKitTests/Fixtures';
const config: RenderConfig = { brand: 'izzy', appearance: 'dark', direction: 'rtl', textSize: 'largest', locale: PSEUDO_RTL };

describe('the run plan and report contract', () => {
  it('encodeRunPlan gives the fixture’s bytes, keys in the Swift struct’s order', () => {
    // test input: the fixture's own values, given in an order other than the struct's to prove the encoder orders them
    const plan = {
      units: [{
        minTarget: 44,
        expectedCanvas: expectedCanvas('Button', 'disabled', config),
        launchArguments: launchArguments('Button', 'disabled', config, 'en'),
        configKey: 'izzy,dark,rtl,largest,pseudo-rtl',
        state: 'disabled',
        component: 'Button',
        id: 'ios:rendered:Button/disabled@izzy,dark,rtl,largest,pseudo-rtl',
      }],
      snapshot: { perceptualPrecision: SNAPSHOT_PERCEPTUAL_PRECISION, precision: SNAPSHOT_PRECISION, record: 'never', compare: true, directory: '/test-input/snapshots' },
      reportPath: '/test-input/run/report.json',
      bundleId: 'agency.izzy.izzy-ds.test-input',
      version: 1,
    } as RunPlan;
    expect(encodeRunPlan(plan)).toBe(readFileSync(`${FIXTURES}/run-plan.json`, 'utf8'));
    expect(runPlanSchema.parse(JSON.parse(readFileSync(`${FIXTURES}/run-plan.json`, 'utf8')))).toEqual(plan);
  });

  it('precision 1 and perceptual precision 0.98', () => {
    expect([SNAPSHOT_PRECISION, SNAPSHOT_PERCEPTUAL_PRECISION]).toEqual([1, 0.98]);
  });

  it('runReportSchema parses the runner’s report fixture', () => {
    const report = runReportSchema.parse(JSON.parse(readFileSync(`${FIXTURES}/run-report.json`, 'utf8')));
    expect(report.units.map((u) => [u.status, u.snapshot, u.audits.length, u.launches])).toEqual([['ran', 'compared', 7, 1], ['error', 'skipped', 0, 1]]);
    expect(report.units.map((u) => u.notes)).toEqual([['test input: a note'], []]);
    expect(report.units[1]!.detail).toMatch(/^gallery config not applied/);
  });

  // review 2 finding 4: nothing stops a run whose kit copy is older than the CLI, so its report is read
  it('a report from a runner older than `launches` and `notes` is read: one launch, no notes', () => {
    const today = JSON.parse(readFileSync(`${FIXTURES}/run-report.json`, 'utf8')) as { version: 1; units: Record<string, unknown>[] };
    const older = { ...today, units: today.units.map(({ launches: _l, notes: _n, ...rest }) => rest) }; // the fixture as it was before the two fields
    const report = runReportSchema.parse(older);
    expect(report.units.map((u) => [u.launches, u.notes])).toEqual([[1, []], [1, []]]);
    expect(report.units.map(({ launches: _l, notes: _n, ...rest }) => rest)).toEqual(older.units);
  });

  it('an audit issue carries its element\'s identifier and how many elements have it; one from an older runner has neither', () => {
    const issues = runReportSchema.parse(JSON.parse(readFileSync(`${FIXTURES}/run-report.json`, 'utf8'))).units[0]!.issues;
    expect(issues.map((i) => [i.element, i.identifier, i.identifierCount])).toEqual([['ds.control.chip', undefined, undefined], ['button:test input', '', 0], ['test-input.link', 'test-input.link', 1], ['test-input.unread', 'test-input.unread', 0]]);
    expect(issues.map((i) => i.treeUnread)).toEqual([undefined, undefined, undefined, true]);
    const older = { version: 1, units: [{ id: 'x', status: 'ran', audits: [], issues: [{ rule: 'ios/a11y-contrast', message: 'm', element: 'button:x' }], snapshot: 'skipped' }] };
    expect(runReportSchema.parse(older).units[0]!.issues).toEqual(older.units[0]!.issues);
    for (const bad of [{ identifier: 1 }, { identifierCount: -1 }, { identifierCount: 1.5 }]) {
      expect(runReportSchema.safeParse({ ...older, units: [{ ...older.units[0], issues: [{ ...older.units[0]!.issues[0], ...bad }] }] }).success, JSON.stringify(bad)).toBe(false);
    }
  });

  // review 1 of #219, finding 7: the four fields that prove which element an issue is on are read as a set. Every line is a
  // test input; the allowed ones are what a kit copy can write (auditIssue, targetSizeIssues, fontIssues, the snapshot step)
  it('an issue whose proof fields contradict each other is no report of this version', () => {
    const AUDIT = 'ios/a11y-contrast', SIZE = 'ios/target-size', SNAP = 'ios/snapshot-mismatch';
    const proof = (identifier?: string, identifierCount?: number, lookalikeCount?: number, elementNumber?: number, treeUnread?: boolean) => ({ identifier, identifierCount, lookalikeCount, elementNumber, treeUnread });
    const parses = (rule: string, element: string, fields: ReturnType<typeof proof>) => runReportSchema.safeParse({
      version: 1, units: [{ id: 'x', status: 'ran', audits: [], issues: [{ rule, message: 'm', element, ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) }], snapshot: 'skipped' }],
    });
    const allowed: [string, string, string, ReturnType<typeof proof>][] = [
      ['an identifier proven its own', AUDIT, 'checkout', proof('checkout', 1, 0, 1)],
      ['one that an element without one is printed as, after it', AUDIT, 'button:Open', proof('button:Open', 1, 1, 1)],
      ['the same, before it', AUDIT, 'button:Open', proof('button:Open', 1, 1, 2)],
      ['a shared one', AUDIT, 'row', proof('row', 3, 0, 2)],
      ['a shared one, its element not told from another', AUDIT, 'row', proof('row', 2, 0, 0)],
      ['an element that a tree does not show', AUDIT, 'gone', proof('gone', 0, 0, 0)],
      ['an element that only the later tree shows', AUDIT, 'new', proof('new', 0, 0, 1)],
      ['one the later tree does not show once, that an element without one is printed as', AUDIT, 'button:Open', proof('button:Open', 0, 1, 2)],
      // a made number moves on past an element's own name: two of `row` beside one named `row (2)` are `row` and `row (3)`
      ['a shared one whose number is above its count', AUDIT, 'row', proof('row', 2, 0, 3)],
      ['an element without an identifier', AUDIT, 'button:Open', proof('', 0, 0, 2)],
      ['one without a label either, not placed', AUDIT, 'type-99:', proof('', 0, 0, 0)],
      ['an element that could not be read', AUDIT, '', proof('', 0, 0, 0)],
      ['a tree that could not be read', AUDIT, 'checkout', proof('checkout', 0, 0, 0, true)],
      ['the first of the two could not', AUDIT, 'row', proof('row', 2, 0, 1, true)],
      ['neither it nor the element', AUDIT, '', proof('', 0, 0, 0, true)],
      ['a target size', SIZE, 'button:', proof(undefined, undefined, undefined, 2)],
      ['a snapshot', SNAP, 'snapshot', proof()],
      ['a copy before #208: an audit', AUDIT, 'checkout', proof('checkout', 1)],
      ['a copy before #208: an audit of an element without an identifier', AUDIT, 'button:Open', proof('', 0)],
      ['a copy before #206, or a target size before #208', AUDIT, 'button:Open', proof()],
      ['a target size of a copy before #208', SIZE, 'button:', proof()],
    ];
    for (const [why, rule, element, fields] of allowed) expect(parses(rule, element, fields).success, why).toBe(true);
    const refused: [string, string, string, ReturnType<typeof proof>][] = [
      ['the review\'s input: a proven identifier that is not the element\'s name', AUDIT, 'button:Open', proof('checkout', 1, 0)],
      ['the same with a number', AUDIT, 'button:Open', proof('checkout', 1, 0, 1)],
      ['the same from a copy before #208', AUDIT, 'button:Open', proof('checkout', 1)],
      ['a proven identifier with no number', AUDIT, 'checkout', proof('checkout', 1, 0)],
      ['a proven identifier whose element is not placed', AUDIT, 'checkout', proof('checkout', 1, 0, 0)],
      ['a proven identifier on a second element of its name', AUDIT, 'checkout', proof('checkout', 1, 0, 2)],
      // review 2 of #219, finding 4: at most one element is printed so, and there is a second one
      ['a second element of a name that no tree holds twice', AUDIT, 'checkout', proof('checkout', 0, 0, 2)],
      ['the same beside a tree that could not be read', AUDIT, 'checkout', proof('checkout', 0, 0, 2, true)],
      ['a count without an identifier', AUDIT, 'button:Open', proof('', 1, 0, 1)],
      ['a look-alike without an identifier', AUDIT, 'button:Open', proof('', 0, 1, 1)],
      ['a name that is an identifier, reported as none', AUDIT, 'checkout', proof('', 0, 0, 1)],
      ['an identifier on an element without a name', AUDIT, '', proof('checkout', 1, 0, 1)],
      ['a number on an element without a name', AUDIT, '', proof('', 0, 0, 1)],
      ['an identifier and no count', AUDIT, 'checkout', proof('checkout', undefined, 0, 1)],
      ['a number alone on an audit', AUDIT, 'checkout', proof(undefined, undefined, undefined, 1)],
      ['an identifier on a target size', SIZE, 'checkout', proof('checkout', 1, 0, 1)],
      ['a target size that is not placed', SIZE, 'button:', proof(undefined, undefined, undefined, 0)],
      ['a proven identifier beside a tree that could not be read', AUDIT, 'checkout', proof('checkout', 1, 0, 1, true)],
      ['trees that were read, said so', AUDIT, 'checkout', proof('checkout', 1, 0, 1, false)],
      ['an unread tree in a copy before #208', AUDIT, 'checkout', proof('checkout', 0, undefined, undefined, true)],
      ['an unread tree on a target size', SIZE, 'button:', proof(undefined, undefined, undefined, 1, true)],
      ['an unread tree on a snapshot', SNAP, 'snapshot', proof(undefined, undefined, undefined, undefined, true)],
      ['a number on a snapshot', SNAP, 'snapshot', proof(undefined, undefined, undefined, 1)],
    ];
    for (const [why, rule, element, fields] of refused) {
      const r = parses(rule, element, fields);
      expect(r.success, why).toBe(false);
      expect(r.error!.issues[0]!.path.slice(0, 4), why).toEqual(['units', 0, 'issues', 0]);
    }
  });

  it('runReportSchema is strict: an unknown key, a wrong status, a missing audits list, a launch count or notes of a wrong type does not parse', () => {
    const good = { version: 1, units: [{ id: 'x', status: 'ran', audits: [], issues: [], snapshot: 'skipped', launches: 1, notes: ['test input'] }] };
    expect(runReportSchema.safeParse(good).success).toBe(true);
    expect(runReportSchema.safeParse({ ...good, extra: 1 }).success).toBe(false);
    expect(runReportSchema.safeParse({ version: 2, units: [] }).success).toBe(false);
    expect(runReportSchema.safeParse({ version: 1, units: [{ ...good.units[0], status: 'passed' }] }).success).toBe(false);
    const { audits: _a, ...noAudits } = good.units[0]!;
    expect(runReportSchema.safeParse({ version: 1, units: [noAudits] }).success).toBe(false);
    for (const launches of [-1, 1.5, '1', null]) expect(runReportSchema.safeParse({ version: 1, units: [{ ...good.units[0], launches }] }).success, String(launches)).toBe(false);
    for (const notes of ['x', [1], null]) expect(runReportSchema.safeParse({ version: 1, units: [{ ...good.units[0], notes }] }).success, String(notes)).toBe(false);
  });
});
