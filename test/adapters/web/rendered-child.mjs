// The child of run-rendered.slow.test.ts's stop-signal test (Plan 4 Task 12, round 2, row 3): runs runRendered on a
// fixture in this process, with the sources loaded as they are (`.js` imports resolved to the `.ts` files beside them, as
// scaling-child.mjs does), so the test can stop it with a signal mid-run. The serve command gets an extra argument, a
// marker the fixture's serve.mjs ignores, so the test can tell this run's server from any other.
// Usage: node rendered-child.mjs <fixture root> <marker> [routes as JSON]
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
const src = (rel) => import(pathToFileURL(path.join(repo, 'src', rel)).href);

const [root, marker] = process.argv.slice(2);
const { loadConfig } = await src('core/config.ts');
const { loadRegistry } = await src('core/registry.ts');
const { loadSpecs } = await src('spec/load.ts');
const { webOptionsSchema } = await src('adapters/web/options.ts');
const { runRendered } = await src('adapters/web/rendered/run-rendered.ts');

const config = await loadConfig(root);
const options = webOptionsSchema.parse(config.platforms.web?.options ?? {});
options.rendered = { ...options.rendered, serve: [...options.rendered.serve, marker] };
// an optional third argument: the routes to render instead of the config's, as JSON (the stop test's busy route)
if (process.argv[4] !== undefined) options.rendered.routes = JSON.parse(process.argv[4]);
const results = await runRendered({
  root, config, options, registry: await loadRegistry(root), specs: (await loadSpecs(root)).specs, tier: 'pr', scope: { all: true },
});
process.stdout.write(`${JSON.stringify(results.map((r) => [r.unit, r.outcome]))}\n`);
