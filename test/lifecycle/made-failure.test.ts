// TEMPORARY (#135): fails on purpose, to show the issue that a red night opens. Never merged.
import { expect, it } from 'vitest';

it('a made failure, for the proof of the nightly report', () => {
  expect('this test fails on purpose').toBe('so that the report job opens its issue');
});
