// The one predicate for "a tool call succeeded" (review D18): exit 0, no signal, no timeout, no output cut by the cap.
import { describe, expect, it } from 'vitest';
import { errorText, succeeded } from '../../../../src/adapters/ios/rendered/tool.js';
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

describe('errorText (review 2 F09)', () => {
  it('never throws, whatever was thrown', () => {
    expect(errorText(new Error('test input: boom'))).toBe('test input: boom');
    expect(errorText('test input: text')).toBe('test input: text');
    expect(errorText(undefined)).toBe('undefined');
    const fixed = 'it failed with a value izzy-ds can\'t show as text';
    expect(errorText(Object.create(null))).toBe(fixed); // test input: no toString at all
    expect(errorText({ toString: () => { throw new Error('test input'); } })).toBe(fixed);
    const badMessage = new Error('x');
    Object.defineProperty(badMessage, 'message', { get: () => { throw new Error('test input'); } });
    expect(errorText(badMessage)).toBe(fixed);
  });
});
