// Every way the rendered stage can't run reaches the reader as a not-run unit that says what to do (Plan 4 Task 16,
// second slice). The projects are test inputs: test/fixtures/web-source (no `rendered` options), test/fixtures/web-static
// (a gallery, routes and a Button spec; its README labels each page). Nothing here starts a server or a browser.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { webAdapter } from '../../../src/adapters/web/index.js';
import { webOptionsSchema, type WebOptions } from '../../../src/adapters/web/options.js';
import { missingChromium } from '../../../src/adapters/web/rendered/browser.js';
import { galleryGap, renderedEnv, runRendered } from '../../../src/adapters/web/rendered/run-rendered.js';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { loadConfig } from '../../../src/core/config.js';
import { HOME_DIR, OUTPUT_DIR } from '../../../src/core/layout.js';
import { loadRegistry } from '../../../src/core/registry.js';
import { cliCommand } from '../../../src/lifecycle/package.js';
import { loadSpecs } from '../../../src/spec/load.js';
import { tempDir } from '../../helpers/temp.js';
import { materializeKitFiles } from './helpers.js';

const fixture = (name: string) => path.join(import.meta.dirname, '../../fixtures', name);

async function ctxOf(name: string, specs?: AdapterContext<WebOptions>['specs']): Promise<AdapterContext<WebOptions>> {
  const root = fixture(name);
  const config = await loadConfig(root);
  return {
    root, config, options: webOptionsSchema.parse(config.platforms.web?.options ?? {}), registry: await loadRegistry(root),
    specs: specs ?? (await loadSpecs(root)).specs, tier: 'pr', scope: { all: true },
  };
}

describe('web:rendered:setup, a project with no rendered options', () => {
  it('is one not-run unit that names the config field to set, and never says the stage is not built', async () => {
    const results = await webAdapter.run(await ctxOf('web-source'), 'rendered');
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ unit: 'web:rendered:setup', scope: 'web', stage: 'rendered', outcome: 'not-run', findings: [] });
    expect(results[0]!.detail).toContain('platforms.web.options.rendered');
    expect(results[0]!.detail).toContain('.izzy-ds/config.json');
    // a React/Vite app without Storybook is the case izzy-ds init can't set up: say it, and say what to do
    expect(results[0]!.detail).toContain('React/Vite');
    expect(results[0]!.detail).toContain('Storybook');
    expect(results[0]!.detail).toContain('source checks only');
    expect(results[0]!.detail).not.toMatch(/isn't built|not built/);
  });
});

// PR #37 review G09: a consumer's themes manifest is its home's, synced under .izzy-ds/home; its build never writes it
describe('web:rendered:setup, a consumer whose synced themes manifest is missing', () => {
  it('names sync, not build', async () => {
    const ctx = await ctxOf('web-static');
    const home = { url: 'https://example.com/home.git', ref: 'main', commit: 'a'.repeat(40), digest: `sha256:${'b'.repeat(64)}` }; // test input
    const consumer = { ...ctx, config: { ...ctx.config, role: 'consumer' as const, home, outputs: [] } };
    const results = await runRendered(consumer);
    expect(results.map((r) => [r.unit, r.outcome, r.detail])).toEqual([
      ['web:rendered:setup', 'error', `${HOME_DIR}/${OUTPUT_DIR}/css/themes.json is missing; run ${await cliCommand(ctx.root, ctx.config.packageDir)} sync`],
    ]);
  });
});

describe('web:rendered:specs, a project with rendered options and no spec for web', () => {
  it('is one not-run unit that says what to write, instead of an empty answer', async () => {
    const ctx = await ctxOf('web-static', []);
    const noRoutes = { ...ctx, options: { ...ctx.options, rendered: { ...ctx.options.rendered!, routes: [] } } }; // nothing else to render
    const results = await runRendered(noRoutes);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ unit: 'web:rendered:specs', scope: 'web', stage: 'rendered', outcome: 'not-run', findings: [] });
    expect(results[0]!.detail).toContain('spec');
  });

  it('stays empty for a scope that names no component (an edit that touches no spec)', async () => {
    const ctx = await ctxOf('web-static', []);
    const narrow = { ...ctx, options: { ...ctx.options, rendered: { ...ctx.options.rendered!, routes: [] } }, scope: { all: false as const, files: [], components: [] } };
    expect(await runRendered(narrow)).toEqual([]);
  });
});

describe('web:rendered:browser, Playwright\'s Chromium is not installed', () => {
  const saved = process.env.PLAYWRIGHT_BROWSERS_PATH;
  afterEach(() => {
    if (saved === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH;
    else process.env.PLAYWRIGHT_BROWSERS_PATH = saved;
  });

  it('is one not-run unit that names the project\'s own Playwright install command, found without launching a browser', async () => {
    const empty = tempDir('izzy-ds-no-browsers-');
    process.env.PLAYWRIGHT_BROWSERS_PATH = empty; // a browsers folder with nothing in it (a test input)
    const ctx = await ctxOf('web-static');
    materializeKitFiles(ctx.root);
    const started = Date.now();
    const results = await runRendered(ctx);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ unit: 'web:rendered:browser', scope: 'web', stage: 'rendered', outcome: 'not-run', findings: [] });
    const detail = results[0]!.detail!;
    expect(detail).toMatch(/chromium_headless_shell-\d+/);
    expect(detail).toContain('install chromium');
    expect(detail).toContain('node_modules'); // the project's own, pinned Playwright, not a bare npx
    expect(detail).not.toContain('npx');
    expect(detail).toContain(empty);
    expect(Date.now() - started).toBeLessThan(15_000); // no build, no server, no browser start
  });
});

describe('galleryGap', () => {
  // a component with some states missing is the check layer's web:coverage; this unit is for a gallery that gives nothing
  it('names the spec components when the gallery shows no state of any of them and there is no route', () => {
    const gap = galleryGap(['Button', 'Card'], [], [], 'states-route');
    expect(gap).toMatchObject({ unit: 'web:rendered:gallery', scope: 'web', stage: 'rendered', outcome: 'not-run', findings: [] });
    expect(gap!.detail).toContain('Button, Card');
    expect(gap!.detail).toContain('.states.ts');
    expect(galleryGap(['Button'], [], [], 'storybook')!.detail).toContain('story');
  });

  it('is null when there is a state or a route to render, or no component to look for', () => {
    expect(galleryGap(['Button', 'Card'], [{ component: 'Button', state: 'default' }], [], 'states-route')).toBeNull();
    expect(galleryGap(['Button'], [], ['/{locale}/list/'], 'states-route')).toBeNull();
    expect(galleryGap([], [], [], 'states-route')).toBeNull();
  });
});

describe('missingChromium looks for the browser of the Playwright the runner uses', () => {
  // npm can put a newer playwright-core at the top of node_modules (an axe peer asks for any) and keep the one that
  // `playwright` depends on beside it; the runner uses the second. A test input tree, written here.
  const put = (root: string, rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  };
  const browsers = (revision: string) => JSON.stringify({ browsers: [{ name: 'chromium-headless-shell', revision }] });

  it('uses the playwright-core nested under playwright, not a newer one at the top', async () => {
    const root = tempDir('izzy-ds-nested-core-');
    put(root, 'package.json', '{"name":"app","version":"1.0.0"}');
    put(root, 'node_modules/@playwright/test/package.json', '{"name":"@playwright/test","version":"1.0.0"}');
    put(root, 'node_modules/playwright/package.json', '{"name":"playwright","version":"1.0.0"}');
    put(root, 'node_modules/playwright/node_modules/playwright-core/package.json', '{"name":"playwright-core","version":"1.0.0"}');
    put(root, 'node_modules/playwright/node_modules/playwright-core/browsers.json', browsers('1111'));
    put(root, 'node_modules/playwright-core/package.json', '{"name":"playwright-core","version":"2.0.0"}');
    put(root, 'node_modules/playwright-core/browsers.json', browsers('2222'));
    const cache = tempDir('izzy-ds-browsers-');
    mkdirSync(path.join(cache, 'chromium_headless_shell-2222')); // the top-level core's browser is there; the runner's is not
    const missing = await missingChromium(root, { PLAYWRIGHT_BROWSERS_PATH: cache });
    expect(missing).toEqual({ folder: 'chromium_headless_shell-1111', root: cache });
  });
});

describe('renderedEnv, the environment of the build and the server', () => {
  // astro preview (7.2 and later) starts itself as a detached background process and exits 0 when it sees an AI agent
  // (AI_AGENT, CLAUDECODE): the stage's server would then "exit" at once. Astro's documented opt-out is these two variables.
  it('keeps Astro\'s preview and dev servers in the foreground, where the stage owns and stops them', () => {
    const env = renderedEnv('states-route');
    expect(env).toMatchObject({ IZZY_DS_PSEUDO: '1', ASTRO_PREVIEW_BACKGROUND: '0', ASTRO_DEV_BACKGROUND: '0' });
    expect(env).not.toHaveProperty('STORYBOOK_DISABLE_TELEMETRY');
  });

  it('turns Storybook\'s telemetry off for a Storybook gallery', () => {
    expect(renderedEnv('storybook')).toMatchObject({ IZZY_DS_PSEUDO: '1', STORYBOOK_DISABLE_TELEMETRY: '1', ASTRO_PREVIEW_BACKGROUND: '0' });
  });
});
