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
