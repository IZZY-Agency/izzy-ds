// Issue #33, item 1, and review W01 of PR #47: a project build that fails and a server that never answers are
// operational failures. Each reaches the reader as its own unit (`web:rendered:build`, `web:rendered:server`) with the
// exit or timeout detail, and its outcome is 'error': exit 2 at every enforcement level, never excused by a gap. The project is test/fixtures/web-static (a test input, its README labels each page); the
// build and serve commands below are test inputs: node one-liners that exit 3, and that run without answering.
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { webOptionsSchema, type WebOptions } from '../../../src/adapters/web/options.js';
import { missingChromium } from '../../../src/adapters/web/rendered/browser.js';
import { runRendered } from '../../../src/adapters/web/rendered/run-rendered.js';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { loadConfig } from '../../../src/core/config.js';
import { loadRegistry } from '../../../src/core/registry.js';
import { loadSpecs } from '../../../src/spec/load.js';
import { evaluate } from '../../../src/core/outcomes.js';
import type { CheckUnitResult, ScopePolicy } from '../../../src/core/types.js';
import { tempDir } from '../../helpers/temp.js';
import { headlessShellAt, materializeKitFiles, PORT_WAIT_MS, withPortLock } from './helpers.js';

// the fixture's server address (its config's baseUrl): the tests that start a server on it hold the machine-wide port
// lock, as server.test.ts and the rendered runs do, so a run beside them never sees 'already in use'
const PORT = 4391;

const root = path.join(import.meta.dirname, '../../fixtures', 'web-static');

async function ctxWith(rendered: Partial<NonNullable<WebOptions['rendered']>>): Promise<AdapterContext<WebOptions>> {
  const config = await loadConfig(root);
  const options = webOptionsSchema.parse(config.platforms.web?.options ?? {});
  return {
    root, config, options: { ...options, rendered: { ...options.rendered!, ...rendered } }, registry: await loadRegistry(root),
    specs: (await loadSpecs(root)).specs, tier: 'pr', scope: { all: true },
  };
}

describe('the rendered stage when the build or the server fails (#33)', () => {
  const saved = process.env.PLAYWRIGHT_BROWSERS_PATH;
  beforeEach(async () => {
    materializeKitFiles(root);
    // a browsers folder holding the headless shell the fixture's Playwright wants, so the stage goes on to the build
    const browsers = tempDir('izzy-ds-browsers-');
    process.env.PLAYWRIGHT_BROWSERS_PATH = browsers;
    const missing = await missingChromium(root);
    if (missing !== null) headlessShellAt(browsers, missing.folder);
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH;
    else process.env.PLAYWRIGHT_BROWSERS_PATH = saved;
  });

  it('a build that exits nonzero is the web:rendered:build error unit, with the exit code and stderr', async () => {
    const results = await runRendered(await ctxWith({ build: ['node', '-e', "console.error('build broke (test input)'); process.exit(3)"] }));
    expect(results.map((r) => [r.unit, r.outcome])).toEqual([['web:rendered:build', 'error']]);
    expect(results[0]!.detail).toContain('code 3');
    expect(results[0]!.detail).toContain('build broke (test input)');
  });

  it('a server that never answers is the web:rendered:server error unit, with the address and the time it waited', async () => {
    const results = await withPortLock(PORT, async () =>
      runRendered(await ctxWith({ build: null, serve: ['node', '-e', 'setInterval(() => {}, 1000)'], startTimeoutMs: 1500 })));
    expect(results.map((r) => [r.unit, r.outcome])).toEqual([['web:rendered:server', 'error']]);
    expect(results[0]!.detail).toContain(`http://127.0.0.1:${PORT}`);
    expect(results[0]!.detail).toContain('1500 ms');
  }, PORT_WAIT_MS + 20_000);

  // W01: the exit code an otherwise clean check gives for each failure, at observe, at baseline with a gap that names
  // the unit exactly, and at strict
  it('a failed build or a silent server exits 2 at observe, at baseline with a matching gap, and at strict', async () => {
    const failed: CheckUnitResult[][] = [
      await runRendered(await ctxWith({ build: ['node', '-e', 'process.exit(3)'] })),
      await withPortLock(PORT, async () =>
        runRendered(await ctxWith({ build: null, serve: ['node', '-e', 'setInterval(() => {}, 1000)'], startTimeoutMs: 1500 }))),
    ];
    for (const results of failed) {
      const id = results[0]!.unit;
      const levels: ScopePolicy[] = [
        { level: 'observe', gaps: [] },
        { level: 'baseline', gaps: [{ unit: id, reason: 'test input: a gap that names the unit' }] },
        { level: 'strict', gaps: [] },
      ];
      for (const policy of levels) {
        const ev = evaluate(results, { web: policy }, () => true, { ci: false });
        expect([id, policy.level, ev.exitCode]).toEqual([id, policy.level, 2]);
        expect(ev.excused).toEqual([]);
      }
    }
  }, PORT_WAIT_MS + 20_000); // two stage runs, one waiting 1.5 s for a server (and for the port lock first)
});

// PR #47 review W12: a call that owes the platform-wide answer (it names files) for a project with no route, and names
// no component, confirms that there is nothing platform-wide to render with a pass unit, so check can cache that
// answer instead of asking again; the build and the server are never started for it (the build here would fail).
describe('a files call with no route and no component (W12)', () => {
  it("answers with the pass unit web:rendered:routes, starting nothing", async () => {
    const ctx = await ctxWith({ routes: [], build: ['node', '-e', 'process.exit(3)'] });
    const results = await runRendered({ ...ctx, scope: { all: false, files: ['src/page.html'], components: [] } });
    expect(results.map((r) => [r.unit, r.outcome])).toEqual([['web:rendered:routes', 'pass']]);
    // a call for components only owes no platform-wide answer, so it still gets nothing
    expect(await runRendered({ ...ctx, scope: { all: false, files: [], components: [] } })).toEqual([]);
  });
});
