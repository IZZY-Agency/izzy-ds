// A device's shell for the tests that have no device: the line izzy-ds gives `adb shell` runs in this machine's own sh, with a
// folder of the test in the place of /sdcard. What the line does on a device, the contract test of the emulator shows.
import { spawnSync } from 'node:child_process';
import type { ProcessResult } from '../../src/adapters/android/exec.js';

export function deviceShell(line: string, sdcard: string): ProcessResult {
  const r = spawnSync('sh', ['-c', line.replaceAll('/sdcard', sdcard)], { encoding: 'utf8', timeout: 4_000 });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, timedOut: false, cut: [] };
}
