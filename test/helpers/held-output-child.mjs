// Test input (held-output.ts): real processes that keep a runner's stdout and stderr open. Every one of them ends by itself
// once <folder>/lifeline is gone, so none outlives its test, even one whose id the test never learnt.
//   node held-output-child.mjs leader <folder> <how, as JSON>
//   node held-output-child.mjs helper <folder>
import { spawn } from 'node:child_process';
import { existsSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);

/** Stays up while the folder's lifeline is there. */
export function stay(folder) {
  setInterval(() => {
    if (!existsSync(path.join(folder, 'lifeline'))) process.exit(9);
  }, 100);
}

/** Starts a helper on this process's stdout and stderr, then says in <folder>/ready.json, whole or not at all, who runs. */
export function startHelper(folder, ownGroup) {
  const helper = spawn(process.execPath, [SELF, 'helper', folder], { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true, detached: ownGroup });
  helper.unref();
  writeFileSync(path.join(folder, 'ready.tmp'), JSON.stringify({ leader: process.pid, helper: helper.pid }));
  renameSync(path.join(folder, 'ready.tmp'), path.join(folder, 'ready.json'));
}

if (process.argv[1] === SELF) {
  const [role, folder, json] = process.argv.slice(2);
  if (role === 'helper') stay(folder);
  else {
    const how = JSON.parse(json);
    if (how.deaf) process.on('SIGTERM', () => {});
    if (how.exitsWellOnTerm) process.on('SIGTERM', () => process.exit(0));
    process.stdout.write('started\n');
    startHelper(folder, how.ownGroup);
    if (how.exits === undefined) stay(folder);
    else process.exitCode = how.exits;
  }
}
