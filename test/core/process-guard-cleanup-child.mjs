// The child of process-guard-cleanup.test.ts (issue #100): registers clean-ups with the stop-signal guard's onInterrupt,
// with the sources loaded as they are (`.js` imports resolved to the `.ts` files beside them, as process-guard-child.mjs
// does), prints one JSON line once it is ready, then waits to be stopped. Each clean-up appends a line to `<dir>/log`.
// The clean-ups and the grandchild are test inputs.
//   order      tracks a detached grandchild that ignores SIGTERM (grace 0) and registers one clean-up that logs whether
//              the grandchild still runs, waits 200 ms, then logs `A`; prints `{ grand }`
//   faulty     registers a clean-up that throws, one that rejects, one that never settles, and one that logs `C`
//   unregister registers one that logs `X` and unregisters it, then one that logs `Y`
//   leak       (run with --expose-gc) registers and unregisters 1000 clean-ups, each holding 1 MiB, and prints whether the
//              first is still reachable after a collection and how many SIGINT listeners remain, then exits
// A line on stdin naming a signal emits it on the process (Windows, where a signal can't be sent to a node process).
// Usage: node process-guard-cleanup-child.mjs <dir> <mode>
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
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
const { onInterrupt, track } = await import(pathToFileURL(path.join(repo, 'src/core/process-guard.ts')).href);

const [dir, mode] = process.argv.slice(2);
const log = (line) => appendFileSync(path.join(dir, 'log'), `${line}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
};
const ready = (o = {}) => process.stdout.write(`${JSON.stringify(o)}\n`);

let buf = '';
process.stdin.setEncoding('utf8').on('data', (d) => {
  buf += d;
  let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const signal = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    process.emit(signal, signal);
  }
});

if (mode === 'order') {
  const grand = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], { detached: true, stdio: 'ignore' });
  track(grand, 0);
  onInterrupt(async () => {
    log(`grand:${alive(grand.pid)}`);
    await sleep(200);
    log('A');
  });
  ready({ grand: grand.pid });
} else if (mode === 'faulty') {
  onInterrupt(() => {
    throw new Error('a clean-up that throws');
  });
  onInterrupt(() => Promise.reject(new Error('a clean-up that rejects')));
  onInterrupt(() => new Promise(() => {}));
  onInterrupt(() => log('C'));
  ready();
} else if (mode === 'unregister') {
  const off = onInterrupt(() => log('X'));
  off();
  off(); // twice: no effect
  onInterrupt(() => log('Y'));
  ready();
} else if (mode === 'leak') {
  let first;
  for (let i = 0; i < 1000; i++) {
    const held = Buffer.alloc(1024 * 1024);
    const fn = () => log(String(held.length));
    if (i === 0) first = new WeakRef(fn);
    onInterrupt(fn)();
  }
  await sleep(0);
  globalThis.gc();
  ready({ retained: first.deref() !== undefined, listeners: process.listenerCount('SIGINT') });
  process.exit(0);
}
setInterval(() => {}, 1000);
