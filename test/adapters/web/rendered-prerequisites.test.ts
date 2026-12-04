// Issue #33, item 1: a project build that fails and a server that never answers are prerequisites the rendered stage
// could not meet. Each reaches the reader as its own not-run unit, with the exit or timeout detail, never as the
// `web:rendered:setup` error. The project is test/fixtures/web-static (a test input, its README labels each page); the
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
import { tempDir } from '../../helpers/temp.js';
import { headlessShellAt, materializeKitFiles } from './helpers.js';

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

  it('a build that exits nonzero is the web:rendered:build not-run unit, with the exit code and stderr', async () => {
    const results = await runRendered(await ctxWith({ build: ['node', '-e', "console.error('build broke (test input)'); process.exit(3)"] }));
    expect(results.map((r) => [r.unit, r.outcome])).toEqual([['web:rendered:build', 'not-run']]);
    expect(results[0]!.detail).toContain('code 3');
    expect(results[0]!.detail).toContain('build broke (test input)');
  });

  it('a server that never answers is the web:rendered:server not-run unit, with the address and the time it waited', async () => {
    const results = await runRendered(await ctxWith({ build: null, serve: ['node', '-e', 'setInterval(() => {}, 1000)'], startTimeoutMs: 1500 }));
    expect(results.map((r) => [r.unit, r.outcome])).toEqual([['web:rendered:server', 'not-run']]);
    expect(results[0]!.detail).toContain('http://127.0.0.1:4391');
    expect(results[0]!.detail).toContain('1500 ms');
  });
});

