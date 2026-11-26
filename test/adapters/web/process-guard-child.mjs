// The child of process-guard.test.ts (Plan 4 Task 12, round 2, row 3): tracks three detached children with the shared
// stop-signal guard, with the sources loaded as they are (`.js` imports resolved to the `.ts` files beside them, as
// rendered-child.mjs does), prints their pids as one JSON line, then waits to be stopped by a signal.
//   polite   (grace 3000) a SIGTERM handler that writes `<dir>/polite.term`, then exits
//   stubborn (grace 600)  ignores SIGTERM, so it is killed once its grace is over
//   quick    (grace 0)    a SIGTERM handler that writes `<dir>/quick.term`: it must be SIGKILLed at once, never asked
// Usage: node process-guard-child.mjs <dir>
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.includes('/src/')) {
      const url = new URL(`${specifier.slice(0, -3)}.ts`, context.parentURL);
      if (existsSync(url)) return { url: url.href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { track } = await import(pathToFileURL(path.join(repo, 'src/adapters/web/process-guard.ts')).href);

const dir = process.argv[2];
const polite = (marker) => `require('fs'); process.on('SIGTERM', () => { require('fs').writeFileSync(${JSON.stringify(path.join(dir, marker))}, 'x'); process.exit(0); }); setInterval(() => {}, 1000);`;
const stubborn = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);";
const start = (code, grace) => {
  const child = spawn(process.execPath, ['-e', code], { detached: true, stdio: 'ignore' });
  track(child, grace);
  return child.pid;
};
const pids = { polite: start(polite('polite.term'), 3000), stubborn: start(stubborn, 600), quick: start(polite('quick.term'), 0) };
process.stdout.write(`${JSON.stringify(pids)}\n`);
setInterval(() => {}, 1000);
