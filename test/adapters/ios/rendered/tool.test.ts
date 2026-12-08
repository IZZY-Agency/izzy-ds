// The one predicate for "a tool call succeeded" (review D18): exit 0, no signal, no timeout, no output cut by the cap.
import { describe, expect, it } from 'vitest';
import { succeeded } from '../../../../src/adapters/ios/rendered/tool.js';
import { done } from './support.js';

describe('succeeded', () => {
  it('is true only for exit 0 with no signal, no timeout and no overflow', () => {
    expect(succeeded(done(0))).toBe(true);
    expect(succeeded(done(1))).toBe(false);
    expect(succeeded({ ...done(0), overflowed: true })).toBe(false);
    expect(succeeded({ ...done(0), timedOut: true })).toBe(false);
    expect(succeeded({ ...done(0), signal: 'SIGTERM' })).toBe(false);
    expect(succeeded({ ...done(0), code: null })).toBe(false);
  });
});
