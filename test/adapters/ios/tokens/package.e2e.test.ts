import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { canRun } from '../../../helpers/mac-only.js';
import { examplePackage, MINUTES, SIMULATOR, tail, TESTS, xcodebuild } from './example-package.js';

// Mac only, on request (IZZY_DS_IOS_E2E=1): the generated DSTokens package's own tests, on the pinned simulator, which
// these boot. package-build.e2e.test.ts compiles the same package without one.
const E2E = canRun(process.env.IZZY_DS_IOS_E2E === '1', 'IZZY_DS_IOS_E2E is not 1');

describe.runIf(E2E)('the DSTokens package (Xcode)', () => {
  it('passes its colour-resolution test on the pinned simulator', async () => {
    const r = await xcodebuild(await examplePackage(), ['test', '-destination', SIMULATOR]);
    expect(r.code, tail(r)).toBe(0);
    expect(r.stdout, tail(r)).toMatch(/Test run with [1-9]\d* tests? in \d+ suites? passed/);
  }, 20 * MINUTES);

  it('fails when one expected byte is wrong', async () => {
    const dir = await examplePackage();
    const file = path.join(dir, TESTS);
    const before = readFileSync(file, 'utf8');
    const after = before.replace(/== \[(\d+),/, (_m, n: string) => `== [${(Number(n) + 1) % 256},`);
    expect(after).not.toBe(before);
    writeFileSync(file, after);
    const r = await xcodebuild(dir, ['test', '-destination', SIMULATOR]);
    expect(r.code, tail(r)).not.toBe(0);
    expect(r.stdout, tail(r)).toMatch(/Expectation failed: rgba8\(/);
  }, 20 * MINUTES);
});
