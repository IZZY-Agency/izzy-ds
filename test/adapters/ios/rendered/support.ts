// Test support for the iOS rendered stage: a fake Exec that records every spawn and answers from a script.
import type { Exec, ExecOptions, ExecResult } from '../../../../src/adapters/ios/exec.js';

export interface Call { file: string; args: string[]; opts: ExecOptions }
export type Script = (file: string, args: string[], opts: ExecOptions) => ExecResult | Promise<ExecResult>;

export const done = (code: number, stdout = '', stderr = ''): ExecResult => ({ code, signal: null, stdout, stderr, timedOut: false, overflowed: false });
export const timedOut = (): ExecResult => ({ code: null, signal: 'SIGTERM', stdout: '', stderr: '', timedOut: true, overflowed: false });

export function fakeExec(script: Script): { exec: Exec; calls: Call[] } {
  const calls: Call[] = [];
  const exec: Exec = async (file, args, opts) => {
    calls.push({ file, args: [...args], opts });
    return script(file, args, opts);
  };
  return { exec, calls };
}
