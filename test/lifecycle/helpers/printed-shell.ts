// Runs a command line izzy-ds printed the way its reader does (Codex re-check R1-10, R3-11, R4-12): in a POSIX shell, or in
// PowerShell on Windows (printShell), from `cwd`, and returns what it wrote to stdout.
import { runChild } from '../../helpers/child.js';

export function runPrinted(commandLine: string, cwd: string): string {
  if (process.platform === 'win32') {
    return runChild('the printed command in PowerShell', 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', commandLine], { cwd }).replaceAll('\r\n', '\n');
  }
  return runChild('the printed command in sh', '/bin/sh', ['-c', commandLine], { cwd });
}
