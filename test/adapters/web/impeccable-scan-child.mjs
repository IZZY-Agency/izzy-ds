// The child of impeccable-scan-guard.test.ts (issue #33, item 2): runs impeccable-run's spawnDetect, the spawn every
// impeccable scan goes through (the source files and the rendered stage's URLs), with the sources loaded as they are
// (`.js` imports resolved to the `.ts` files beside them, as test/core/process-guard-child.mjs does). The "engine" it spawns is a
// test input: a node one-liner that starts one more process in its group, writes both pids to `<dir>/pids.json`, and
// runs until it is killed. The test then stops this process with SIGINT, as a Ctrl-C to `izzy-ds check` would.
// Usage: node impeccable-scan-child.mjs <dir>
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
const { spawnDetect } = await import(pathToFileURL(path.join(repo, 'src/adapters/web/source/impeccable-run.ts')).href);

const dir = process.argv[2];
const engine = `
const { spawn } = require('node:child_process');
const browser = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
require('node:fs').writeFileSync(${JSON.stringify(path.join(dir, 'pids.json'))}, JSON.stringify({ engine: process.pid, browser: browser.pid }));
setInterval(() => {}, 1000);`;
await spawnDetect(process.execPath, ['-e', engine], dir, 60_000, undefined);
