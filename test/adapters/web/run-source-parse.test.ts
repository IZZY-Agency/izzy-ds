import { realpathSync } from 'node:fs';
import path from 'node:path';
import * as oxc from 'oxc-parser';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../../src/core/config.js';
import { loadRegistry } from '../../../src/core/registry.js';
import { webOptionsSchema } from '../../../src/adapters/web/options.js';
import { runSource } from '../../../src/adapters/web/source/run-source.js';
import { webTokenUsage } from '../../../src/adapters/web/usage.js';

// Every script, script block and template expression the scanner reads goes through oxc's parseSync: script files
// and blocks as `block.<lang>`, template expressions as `expression.ts`. This counts them.
vi.mock('oxc-parser', { spy: true });

// test/fixtures/web-source is a test input (see its README.md).
const fixture = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-source'));
const ctxOf = async () => {
  const config = await loadConfig(fixture);
  return {
    root: fixture, config, options: webOptionsSchema.parse(config.platforms.web?.options ?? {}), registry: await loadRegistry(fixture),
    specs: [], tier: 'pr' as const, scope: { all: true } as const,
  };
};
const parses = () => {
  const names = vi.mocked(oxc.parseSync).mock.calls.map(([name]) => name);
  return { scripts: names.filter((n) => n.startsWith('block.')).length, expressions: names.filter((n) => n === 'expression.ts').length };
};

describe('each source file is parsed once', () => {
  it('in a source run: the value scope, the scanner and its markers share one parse', async () => {
    const ctx = await ctxOf();
    vi.mocked(oxc.parseSync).mockClear();
    await runSource(ctx);
    // Button.tsx, notes.ts and util.ts once each; Card.vue's one :style expression once
    expect(parses()).toEqual({ scripts: 3, expressions: 1 });
  }, 60_000);

  it('in webTokenUsage: its sites, classes and blocks share one parse', async () => {
    const ctx = await ctxOf();
    vi.mocked(oxc.parseSync).mockClear();
    await webTokenUsage(ctx, ['src/Button.tsx', 'src/Card.vue']);
    expect(parses()).toEqual({ scripts: 1, expressions: 1 });
  });
});
