// Test-only: whether a process a test started (or a stub started for it) is gone, and whether an id is still that process's.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// A killed process whose parent is gone is reparented to PID 1; in a container whose PID 1 doesn't reap (CI's
// Playwright image), it stays a zombie, which `kill(pid, 0)` still finds. A zombie runs nothing, so it counts as gone.
// So does one reaped between that check and this read, which then fails: counting the failed read as "running" made a
// process that had gone look alive again on the next look (the node-min flake on PR #14, 6ba72d2).
function zombieOrReaped(pid: number): boolean {
  if (process.platform !== 'linux') return false;
  let stat: string;
  try {
    stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ESRCH';
  }
  return stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3) === 'Z';
}

/** Whether `pid` runs nothing any more: no such process, or a zombie. Once true, it stays true. */
export function gone(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ESRCH';
  }
  return zombieOrReaped(pid);
}

/**
 * The command line `pid` runs now, or '' when there is no such process or it can't be told. The id of a process that has
 * gone may be another's: a test looks here for something only its own process was given before it kills by id.
 */
export function commandLine(pid: number): string {
  try {
    if (process.platform === 'linux') return readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ');
    const [cmd, args] = process.platform === 'win32'
      ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`]] as const
      : ['ps', ['-ww', '-o', 'command=', '-p', String(pid)]] as const;
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 20_000 });
  } catch {
    return '';
  }
}
