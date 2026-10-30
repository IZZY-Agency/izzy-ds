import { cpSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { packageRoot } from '../../../src/core/package-root.js';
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

describe('webTokenUsage on Tailwind arbitrary values and @apply', () => {
  const temp = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-usage-')));
  afterAll(() => rmSync(temp, { recursive: true, force: true }));
  // a copy of the fixture with the kit's packages linked, plus these test inputs
  const root = path.join(temp, 'project');
  cpSync(fixture, root, { recursive: true });
  symlinkSync(path.join(packageRoot(), 'node_modules'), path.join(root, 'node_modules'), 'dir');
  writeFileSync(path.join(root, 'src/Arb.tsx'), '// Test input\nexport const A = () => <div className="p-[var(--izzy-space-inline-md)] text-(--bg)" />;\n');
  writeFileSync(path.join(root, 'src/apply.css'), '/* Test input */\n.x {\n  @apply bg-surface-raised p-[var(--izzy-space-inline-md)];\n}\n');

  it("counts the var()s of arbitrary-value classes, p-[var(--x)] and text-(--x)", async () => {
    expect(await webTokenUsage(await ctxOf(root), ['src/Arb.tsx'])).toEqual({ 'src/Arb.tsx': ['color.surface.page', 'space.inline.md'] });
  });

  it('counts the classes of a stylesheet @apply, theme names and arbitrary values', async () => {
    expect(await webTokenUsage(await ctxOf(root), ['src/apply.css'])).toEqual({ 'src/apply.css': ['color.surface.raised', 'space.inline.md'] });
  });
});
