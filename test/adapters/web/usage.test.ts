import { realpathSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { loadConfig } from '../../../src/core/config.js';
import { loadRegistry } from '../../../src/core/registry.js';
import { webOptionsSchema, type WebOptions } from '../../../src/adapters/web/options.js';
import { webTokenUsage } from '../../../src/adapters/web/usage.js';

// test/fixtures/web-source is a test input (see its README.md).
const fixture = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-source'));

async function ctxOf(root: string): Promise<AdapterContext<WebOptions>> {
  const config = await loadConfig(root);
  return {
    root, config, options: webOptionsSchema.parse(config.platforms.web?.options ?? {}), registry: await loadRegistry(root),
    specs: [], tier: 'pr', scope: { all: true },
  };
}

describe('webTokenUsage on test/fixtures/web-source', () => {
  it('maps an alias var() and a Tailwind theme class to their tokens', async () => {
    expect(await webTokenUsage(await ctxOf(fixture), ['src/panel.html'])).toEqual({
      'src/panel.html': ['color.surface.page', 'color.surface.raised'],
    });
  });

  it("reads every var() of a stylesheet, a markup file's <style> blocks and style sites, and a script's style sites", async () => {
    expect(await webTokenUsage(await ctxOf(fixture), ['src/a.css', 'src/Card.vue', 'src/Button.tsx'])).toEqual({
      'src/a.css': ['color.text.default', 'space.inline.md'],
      'src/Card.vue': ['space.inline.md'], // its <style> block; --gap is no token
      'src/Button.tsx': ['color.text.default'],
    });
  });

  it('gives an empty list to a file that references no token', async () => {
    expect(await webTokenUsage(await ctxOf(fixture), ['src/b.css', 'src/util.ts', 'src/main.scss'])).toEqual({
      'src/b.css': [],
      'src/util.ts': [],
      'src/main.scss': [],
    });
  });
});
