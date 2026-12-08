// Test-only: whether a process a test started (or a stub started for it) is gone.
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
