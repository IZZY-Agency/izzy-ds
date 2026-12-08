// Test-only preload (PR #16 round 15, row 7): a compile child started with `NODE_OPTIONS=--import=<this file>` and
// IZZY_DS_TEST_CHILD_CPU=<dir> reports its own CPU time. Before each IPC message it sends, it writes its whole process's
// CPU so far (user and system, every thread, in ms) to <dir>/<pid>.json, so the last value written is what the child
// had spent by its last answer. The child is killed with SIGKILL, so nothing runs at its exit. Nothing else changes.
import { writeFileSync } from 'node:fs';
import path from 'node:path';

const dir = process.env.IZZY_DS_TEST_CHILD_CPU;
if (dir !== undefined && typeof process.send === 'function') {
  const send = process.send.bind(process);
  process.send = (...args) => {
    const { user, system } = process.cpuUsage();
    writeFileSync(path.join(dir, `${process.pid}.json`), JSON.stringify({ cpu: (user + system) / 1000 }));
    return send(...args);
  };
}
