// Mac only, on request (IZZY_DS_IOS_E2E=1): the generated DSTokens package and its tests compile for the simulator SDK.
// No simulator is booted, so a CI job that needs nothing but a Mac runs it (macos-suites); the tests that boot one are
// package.e2e.test.ts.
import { describe, expect, it } from 'vitest';
import { canRun } from '../../../helpers/mac-only.js';
import { examplePackage, MINUTES, tail, xcodebuild } from './example-package.js';

const E2E = canRun(process.env.IZZY_DS_IOS_E2E === '1', 'IZZY_DS_IOS_E2E is not 1');

describe.runIf(E2E)('the DSTokens package compiles (Xcode)', () => {
  it('compiles with its tests for the simulator SDK', async () => {
    const r = await xcodebuild(await examplePackage(), ['build-for-testing', '-destination', 'generic/platform=iOS Simulator']);
    expect(r.code, tail(r)).toBe(0);
  }, 20 * MINUTES);
});
