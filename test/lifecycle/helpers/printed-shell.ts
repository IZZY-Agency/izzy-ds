// Runs a command line izzy-ds printed the way its reader does (Codex re-check R1-10, R3-11, R4-12): in a POSIX shell, or in
// PowerShell on Windows (printShell), from `cwd`, and returns what it wrote to stdout.
import { execFileSync } from 'node:child_process';

export function runPrinted(commandLine: string, cwd: string): string {
  if (process.platform === 'win32') {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', commandLine], { cwd, encoding: 'utf8' }).replaceAll('\r\n', '\n');
  }
  return execFileSync('/bin/sh', ['-c', commandLine], { cwd, encoding: 'utf8' });
}
