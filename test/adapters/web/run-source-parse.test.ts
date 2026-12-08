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

describe('the run parse cache', () => {
  it('keeps what the readers need, never a parse tree', async () => {
    const { summaryOf } = await import('../../../src/adapters/web/source/files.js');
    const { readWebProject } = await import('../../../src/adapters/web/project.js');
    const p = await readWebProject(fixture, '.');
    const cache = new Map();
    for (const file of ['src/Card.vue', 'src/Button.tsx', 'src/panel.html']) {
      const text = (await import('node:fs')).readFileSync(path.join(fixture, file), 'utf8');
      const summary = await summaryOf(cache, file, text, p);
      expect(Object.keys(summary).sort()).toEqual(['classSites', 'lines', 'markers', 'sites', 'styleBlocks']); // classSites: Task 22
      // plain data only: what JSON keeps is all there is (an AST holds parents, functions, typed nodes)
      expect(JSON.parse(JSON.stringify(summary))).toEqual(summary);
      expect(await summaryOf(cache, file, text, p)).toBe(summary); // one parse per file
    }
    expect([...cache.keys()].sort()).toEqual(['src/Button.tsx', 'src/Card.vue', 'src/panel.html']);
  });
});
