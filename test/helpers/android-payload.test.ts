import { describe, expect, it } from 'vitest';
import { androidPayload } from './android-payload.js';

describe('androidPayload', () => {
  it('1 is the unpacked payload, in CI or not', () => {
    expect(androidPayload({ IZZY_DS_ANDROID_PAYLOAD: '1' })).toBe(true);
    expect(androidPayload({ IZZY_DS_ANDROID_PAYLOAD: '1', CI: 'true' })).toBe(true);
  });

  it('unset on a developer machine is the source tree', () => {
    expect(androidPayload({})).toBe(false);
  });

  it('unset in CI is refused: a job that lost the variable would test the source and stay green', () => {
    expect(() => androidPayload({ CI: 'true' })).toThrow(/IZZY_DS_ANDROID_PAYLOAD is not set.*CI/);
  });

  it.each(['', '0', 'true', 'yes', ' 1', '11'])('refuses the value %j, naming it', (value) => {
    expect(() => androidPayload({ IZZY_DS_ANDROID_PAYLOAD: value })).toThrow(`IZZY_DS_ANDROID_PAYLOAD is ${JSON.stringify(value)}`);
  });
});
