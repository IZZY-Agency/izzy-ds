import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { execFileExec, type ExecResult } from '../../../../src/adapters/ios/exec.js';
import { iosTokenOutput } from '../../../../src/adapters/ios/tokens/output.js';
import { DEFAULT_DEVELOPER_DIR, toolEnv } from '../../../../src/adapters/ios/toolchain.js';
import { loadTokenSource } from '../../../../src/tokens/resolve.js';
import { canRun } from '../../../helpers/mac-only.js';
import { tempDir } from '../../../helpers/temp.js';
import { config } from './sets.js';

// Mac only, on request (IZZY_DS_IOS_E2E=1): the real example's tokens (examples/izzy) as a DSTokens package, built by
// Xcode (DEVELOPER_DIR, else /Applications/Xcode.app). The `test` cases boot the pinned simulator; the
// `build-for-testing` case compiles the package and its tests for the simulator SDK without booting one.
const E2E = canRun(process.env.IZZY_DS_IOS_E2E === '1', 'IZZY_DS_IOS_E2E is not 1');
const MINUTES = 60_000;
const DEVELOPER_DIR = process.env.DEVELOPER_DIR || DEFAULT_DEVELOPER_DIR;
const SIMULATOR = 'platform=iOS Simulator,name=iPhone 17,OS=27.0';
const TESTS = 'Tests/DSTokensTests/ColorResolutionTests.swift';

async function examplePackage(): Promise<string> {
  const set = (await loadTokenSource(path.resolve('examples/izzy'))).set;
  const files = await iosTokenOutput.generate(set, config({ role: 'both', prefix: 'izzy' }));
  const root = tempDir('izzy-ds-ios-e2e-');
  for (const f of files) {
    mkdirSync(path.dirname(path.join(root, f.path)), { recursive: true });
    writeFileSync(path.join(root, f.path), f.contents);
  }
  return path.join(root, 'tokens-dist/ios/izzy/DSTokens');
}

function xcodebuild(dir: string, args: string[]): Promise<ExecResult> {
  const derived = path.join(path.dirname(dir), 'DerivedData');
  return execFileExec(path.join(DEVELOPER_DIR, 'usr/bin/xcodebuild'), [...args, '-scheme', 'DSTokens', '-derivedDataPath', derived, 'CODE_SIGNING_ALLOWED=NO'], {
    cwd: dir, env: toolEnv(DEVELOPER_DIR, process.env), timeoutMs: 20 * MINUTES,
  });
}
const tail = (r: ExecResult) => `${r.stdout}\n${r.stderr}`.split('\n').slice(-40).join('\n');

describe.runIf(E2E)('the DSTokens package (Xcode)', () => {
  it('compiles with its tests for the simulator SDK', async () => {
    const r = await xcodebuild(await examplePackage(), ['build-for-testing', '-destination', 'generic/platform=iOS Simulator']);
    expect(r.code, tail(r)).toBe(0);
  }, 20 * MINUTES);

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
