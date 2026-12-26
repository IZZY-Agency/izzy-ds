// Test input (held-output.ts): real processes that keep a runner's stdout and stderr open. Every one of them ends by itself
// once <folder>/lifeline is gone, so none outlives its test, even one whose id the test never learnt.
//   node held-output-child.mjs leader <folder> <how, as JSON>
//   node held-output-child.mjs helper <folder>
//   node held-output-child.mjs late-writer <folder> <file> <text>
//   node held-output-child.mjs stubborn <folder>   the exception: it does not look at the lifeline, and ends after a minute
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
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

/** Starts a writer that outlives this process: at <folder>/go it writes `text` to `file`, whose folder it makes when it is gone (as Vitest's reporter does), then <folder>/wrote. */
export function startLateWriter(folder, file, text) {
  const writer = spawn(process.execPath, [SELF, 'late-writer', folder, file, text], { stdio: 'ignore', windowsHide: true, detached: true });
  writer.unref();
}
function lateWriter(folder, file, text) {
  stay(folder);
  const at = setInterval(() => {
    if (!existsSync(path.join(folder, 'go'))) return;
    clearInterval(at);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    writeFileSync(path.join(folder, 'wrote'), '');
  }, 25);
}

if (process.argv[1] === SELF) {
  const [role, folder, json] = process.argv.slice(2);
  if (role === 'helper') stay(folder);
  else if (role === 'late-writer') lateWriter(...process.argv.slice(3));
  else if (role === 'stubborn') setTimeout(() => {}, 60_000);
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
