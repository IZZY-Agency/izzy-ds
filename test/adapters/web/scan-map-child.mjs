// The child of scan-review3.test.ts (R04): wraps node:fs's sync and promise readers before anything loads postcss, runs
// the adoption scan on the project given, and prints one JSON line: every path an fs call was given that lies outside
// that project. Sources are loaded as they are (`.js` imports resolved to the `.ts` files beside them). Usage:
// node scan-map-child.mjs <project dir> <outside dir>
import { existsSync } from 'node:fs';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [project, outside] = process.argv.slice(2);
const touched = [];
let armed = false; // the module loader's own reads of the sources come before the scan runs
const watch = (obj, names) => {
  for (const name of names) {
    const real = obj[name];
    if (typeof real !== 'function') continue;
    obj[name] = function (p, ...rest) {
      const s = typeof p === 'string' ? p : p instanceof URL ? p.pathname : '';
      if (armed && s !== '' && (s.includes(outside) || !path.resolve(s).startsWith(project))) touched.push(`${name} ${s}`);
      return real.call(this, p, ...rest);
    };
  }
};
watch(fs, ['readFileSync', 'existsSync', 'openSync', 'statSync', 'lstatSync', 'realpathSync', 'readdirSync']);
watch(fs.realpathSync, ['native']);
watch(fs.promises, ['readFile', 'open', 'stat', 'lstat', 'realpath', 'readdir']);

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.includes('/src/')) {
      const url = new URL(`${specifier.slice(0, -3)}.ts`, context.parentURL);
      if (existsSync(url)) return { url: url.href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const scan = await import(pathToFileURL(path.resolve(import.meta.dirname, '../../../src/adapters/web/scan.ts')).href);
armed = true;
const facts = await scan.collectWebScan(project);
armed = false;
console.log(JSON.stringify({ touched, notParsed: facts.notParsed, physical: Object.fromEntries(facts.physicalByFile) }));
