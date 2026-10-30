import { realpathSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as glob from '../../../src/core/glob.js';
import { loadConfig } from '../../../src/core/config.js';
import { loadRegistry } from '../../../src/core/registry.js';
import { webOptionsSchema } from '../../../src/adapters/web/options.js';
import { runSource } from '../../../src/adapters/web/source/run-source.js';

// Every walk of the repo goes through expandRepoGlobs; this counts the walks a run makes of the source globs.
vi.mock('../../../src/core/glob.js', { spy: true });

// test/fixtures/web-source is a test input (see its README.md).
const fixture = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-source'));

describe('runSource', () => {
  it.each([
    ['the whole scope', { all: true } as const],
    ['scope.files', { all: false, files: ['src/a.css'], components: [] }],
  ])('walks the source globs once per run, with %s', async (_, scope) => {
    const config = await loadConfig(fixture);
    const ctx = {
      root: fixture, config, options: webOptionsSchema.parse(config.platforms.web?.options ?? {}), registry: await loadRegistry(fixture),
      specs: [], tier: 'pr' as const, scope,
    };
    vi.mocked(glob.expandRepoGlobs).mockClear();
    await runSource(ctx);
    const sourceWalks = vi.mocked(glob.expandRepoGlobs).mock.calls.filter(([, globs]) => JSON.stringify(globs) === JSON.stringify(config.platforms.web!.source));
    expect(sourceWalks).toHaveLength(1);
  }, 60_000);
});
