// PR #21 review (area 2 P2): a plan carries its planning run's full time, so two planning runs never share a digest.
import { describe, expect, it } from 'vitest';
import { planningTime, processIO } from '../../src/cli/command-io.js';
import { fakeIO } from '../support/repo.js';

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

describe('planningTime', () => {
  it("is the process IO's full UTC time, an injected clock's, or the clock's for an IO without one", () => {
    expect(planningTime(processIO())).toMatch(ISO);
    expect(planningTime({ ...fakeIO('/repo'), now: () => '2026-11-26T09:00:00.000Z' })).toBe('2026-11-26T09:00:00.000Z'); // test input
    expect(planningTime(fakeIO('/repo'))).toMatch(ISO);
    expect(processIO().today()).toMatch(/^\d{4}-\d{2}-\d{2}$/); // the journal's appliedAt stays a date
  });
});
