// What the two Xcode tests of the generated DSTokens package share: the real example's tokens (examples/izzy) written as
// a package in a temp folder, and xcodebuild run on it (DEVELOPER_DIR, else /Applications/Xcode.app).
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { execFileExec, type ExecResult } from '../../../../src/adapters/ios/exec.js';
import { iosTokenOutput } from '../../../../src/adapters/ios/tokens/output.js';
import { DEFAULT_DEVELOPER_DIR, toolEnv } from '../../../../src/adapters/ios/toolchain.js';
import { loadTokenSource } from '../../../../src/tokens/resolve.js';
import { tempDir } from '../../../helpers/temp.js';
import { config } from './sets.js';

export const MINUTES = 60_000;
const DEVELOPER_DIR = process.env.DEVELOPER_DIR || DEFAULT_DEVELOPER_DIR;
export const SIMULATOR = 'platform=iOS Simulator,name=iPhone 17,OS=27.0';
export const TESTS = 'Tests/DSTokensTests/ColorResolutionTests.swift';

export async function examplePackage(): Promise<string> {
  const set = (await loadTokenSource(path.resolve('examples/izzy'))).set;
  const files = await iosTokenOutput.generate(set, config({ role: 'both', prefix: 'izzy' }));
  const root = tempDir('izzy-ds-ios-e2e-');
  for (const f of files) {
    mkdirSync(path.dirname(path.join(root, f.path)), { recursive: true });
    writeFileSync(path.join(root, f.path), f.contents);
  }
  return path.join(root, 'tokens-dist/ios/izzy/DSTokens');
}

export function xcodebuild(dir: string, args: string[]): Promise<ExecResult> {
  const derived = path.join(path.dirname(dir), 'DerivedData');
  return execFileExec(path.join(DEVELOPER_DIR, 'usr/bin/xcodebuild'), [...args, '-scheme', 'DSTokens', '-derivedDataPath', derived, 'CODE_SIGNING_ALLOWED=NO'], {
    cwd: dir, env: toolEnv(DEVELOPER_DIR, process.env), timeoutMs: 20 * MINUTES,
  });
}
export const tail = (r: ExecResult) => `${r.stdout}\n${r.stderr}`.split('\n').slice(-40).join('\n');
