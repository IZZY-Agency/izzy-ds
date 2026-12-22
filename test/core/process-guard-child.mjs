// The child of process-guard.test.ts (Plan 4 Task 12, round 2, row 3): tracks three detached children with the shared
// stop-signal guard, with the sources loaded as they are (`.js` imports resolved to the `.ts` files beside them, as
// rendered-child.mjs does), prints their pids as one JSON line, then waits to be stopped by a signal.
//   polite   (grace 3000) a SIGTERM handler that writes `<dir>/polite.term`, then exits
//   stubborn (grace 600)  ignores SIGTERM, so it is killed once its grace is over
//   quick    (grace 0)    a SIGTERM handler that writes `<dir>/quick.term`: it must be SIGKILLed at once, never asked
// With `late` as the second argument (round 3, finding 1) it tracks one child instead,
//   stubborn (grace 1500) ignores SIGTERM,
// prints `{ stubborn }`, and on each line read from stdin while it is being stopped tracks one more detached child that
// ignores SIGTERM (grace 600 for `late`, 0 for `late0`) and prints `{ late }` or `{ late0 }`: a child tracked after the stop
// signal's snapshot, as the rendered stage's ask child is when the runner exits during the grace period.
// With `reap` (round 3, CI) it tracks a stubborn child (grace 300) and a quick one (grace 0), both ended by SIGKILL, and
// wraps process.kill: when the guard re-raises the signal on itself, it prints `{ stubborn, quick }`, each one's ps state at
// that moment ('' once reaped, Z for a zombie, which only this process could reap), and the signal then ends it.
// With `scratch` (issue #172) it makes a scratch folder (makeScratchDir; `<dir>` is its TMPDIR), writes a file into it,
// starts one quick child (grace 0) when a third argument `child` asks for it, and prints `{ folder }` (and `quick`).
// Usage: node process-guard-child.mjs <dir> [late|reap|scratch [child]]
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.includes('/src/')) {
      const url = new URL(`${specifier.slice(0, -3)}.ts`, context.parentURL);
      if (existsSync(url)) return { url: url.href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { track } = await import(pathToFileURL(path.join(repo, 'src/core/process-guard.ts')).href);

const dir = process.argv[2];
const polite = (marker) => `require('fs'); process.on('SIGTERM', () => { require('fs').writeFileSync(${JSON.stringify(path.join(dir, marker))}, 'x'); process.exit(0); }); setInterval(() => {}, 1000);`;
const stubborn = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);";
const start = (code, grace) => {
  const child = spawn(process.execPath, ['-e', code], { detached: true, stdio: 'ignore' });
  track(child, grace);
  return child.pid;
};
const stateOf = (pid) => {
  try {
    return execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim();
  } catch {
    return ''; // no such process
  }
};
if (process.argv[3] === 'scratch') {
  const { makeScratchDir } = await import(pathToFileURL(path.join(repo, 'src/core/safe-fs.ts')).href);
  process.env.TMPDIR = dir;
  const { dir: folder } = await makeScratchDir('izzy-ds-guard-', repo);
  writeFileSync(path.join(folder, 'config.yml'), 'x'); // test input
  process.stdout.write(`${JSON.stringify({ folder, ...(process.argv[4] === 'child' ? { quick: start(stubborn, 0) } : {}) })}\n`);
  setInterval(() => {}, 1000);
} else if (process.argv[3] === 'reap') {
  const pids = { stubborn: start(stubborn, 300), quick: start(stubborn, 0) };
  // The guard re-raises with process.kill(process.pid, signal): wrapped here, so the moment of the re-raise is seen
  // without a listener of its own (which would make the guard re-raise at once, the process living on).
  const kill = process.kill.bind(process);
  process.kill = (pid, signal) => {
    if (pid === process.pid) process.stdout.write(`${JSON.stringify({ stubborn: stateOf(pids.stubborn), quick: stateOf(pids.quick) })}\n`);
    return kill(pid, signal);
  };
  process.stdout.write(`${JSON.stringify(pids)}\n`);
  setInterval(() => {}, 1000);
} else if (process.argv[3] === 'late') {
  process.stdout.write(`${JSON.stringify({ stubborn: start(stubborn, 1500) })}\n`);
  let buf = '';
  process.stdin.setEncoding('utf8').on('data', (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const name = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      process.stdout.write(`${JSON.stringify({ [name]: start(stubborn, name === 'late0' ? 0 : 600) })}\n`);
    }
  });
  setInterval(() => {}, 1000);
} else {
  const pids = { polite: start(polite('polite.term'), 3000), stubborn: start(stubborn, 600), quick: start(polite('quick.term'), 0) };
  process.stdout.write(`${JSON.stringify(pids)}\n`);
  setInterval(() => {}, 1000);
}
