// The hover step's deadline in the suite's per-unit render (Plan 4 Task 12, round 3, finding 4): half of the test's
// timeout from the test's start, and none when Playwright runs with no timeout (0: `--timeout 0`, `--debug`/PWDEBUG,
// `test.setTimeout(0)`).
import { describe, expect, it } from 'vitest';
import { hoverDeadline } from '../../../src/adapters/web/rendered/suite.js';

describe('hoverDeadline', () => {
  it("is half of the test's timeout from the test's start", () => {
    expect(hoverDeadline(1_000_000, 30_000)).toBe(1_015_000);
  });

  it('is no deadline at all when the test has no timeout (0)', () => {
    expect(hoverDeadline(1_000_000, 0)).toBe(Infinity);
  });
});
