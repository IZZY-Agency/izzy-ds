// The child of gate-interrupt.test.ts (issue #100): runs the String Catalog gate with the real process runner
// (execFileExec, so the build is tracked by the stop-signal guard) against the test's temp repo and its temp tree shaped
// like Xcode's developer dir, whose `usr/bin/xcodebuild` is a test-input shell script that starts a long sleep and a
// pipe-holding helper, writes its own pid, the sleep's and the helper's to $IZZY_DS_TEST_PIDS, and waits. The sources
// load as they are (`.js` imports resolved to the `.ts` files beside them, as test/core/process-guard-child.mjs does). Once the stand-in has written the pids it
// prints them with the run folder the gate made, as one JSON line, and waits for the test's SIGINT.
// Usage: node gate-interrupt-child.mjs <root> <developerDir> <pidsFile>
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && specifier.endsWith('.js') && context.parentURL?.includes('/src/')) {
      const url = new URL(`${specifier.slice(0, -3)}.ts`, context.parentURL);
      if (existsSync(url)) return { url: url.href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const load = (rel) => import(pathToFileURL(path.join(repo, rel)).href);
const { CATALOG_GATE_DIR, runCatalogGate } = await load('src/adapters/ios/catalog/gate.ts');
const { execFileExec } = await load('src/adapters/ios/exec.ts');
const { iosOptionsSchema } = await load('src/adapters/ios/options.ts');

const [root, developerDir, pids] = process.argv.slice(2);
const options = iosOptionsSchema.parse({
  project: 'ios/App.xcodeproj', scheme: 'App', appTarget: 'App', bundleId: 'agency.izzy.example',
  catalogBuilds: [{ scheme: 'App', destination: 'generic/platform=iOS Simulator' }], snapshots: 'ios/IzzyDSSnapshots',
});
const config = {
  version: 1, role: 'home', prefix: 'fx', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict', gaps: [] },
  platforms: { ios: { level: 'strict', gaps: [], source: ['ios/**/*.swift'], generated: [], components: [], galleries: [], translations: ['ios/**/*.xcstrings'], options } },
  outputs: ['ios'], outputOptions: {}, packageDir: '.', globalStyles: [], levelChanges: [],
};
const deps = { exec: execFileExec, env: { DEVELOPER_DIR: developerDir, PATH: '/usr/bin:/bin', IZZY_DS_TEST_PIDS: pids }, os: 'darwin', pkgRoot: root, defaultDeveloperDir: '/nonexistent' };

void runCatalogGate({ root, config, options, registry: { tokens: [] }, specs: [], tier: 'pr', scope: { kind: 'all' } }, deps).then(
  (units) => process.stderr.write(`the gate ended before the signal: ${JSON.stringify(units)}\n`),
  (err) => process.stderr.write(`the gate failed: ${err.stack}\n`),
);
const poll = setInterval(() => {
  const text = existsSync(pids) ? readFileSync(pids, 'utf8').trim() : '';
  if (!/^\d+ \d+ \d+$/.test(text)) return;
  clearInterval(poll);
  const [xcodebuild, sleep, helper] = text.split(' ').map(Number);
  const runs = readdirSync(path.join(root, CATALOG_GATE_DIR)).filter((n) => n.startsWith('run-'));
  process.stdout.write(`${JSON.stringify({ xcodebuild, sleep, helper, runs })}\n`);
}, 50);
setInterval(() => {}, 1000);
