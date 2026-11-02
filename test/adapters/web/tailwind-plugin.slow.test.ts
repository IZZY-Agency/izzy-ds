// Plan 4 Task 22, slow: an installed Tailwind plugin (`@plugin "@tailwindcss/typography"`) loads under the tool
// boundary and its raw values are judged; and the scoped run's Tailwind check stays cheap. Needs
// `npm ci --prefix test/fixtures/web-tailwind-plugin`. Both fixtures are test inputs (see their README.md files).
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { loadConfig } from '../../../src/core/config.js';
import { loadRegistry } from '../../../src/core/registry.js';
import type { CheckScope } from '../../../src/core/seams.js';
import { webOptionsSchema, type WebOptions } from '../../../src/adapters/web/options.js';
import { tailwindUnits } from '../../../src/adapters/web/source/tailwind-judge.js';
import { guardedSource } from '../../../src/adapters/web/tool-guard.js';

const fixture = (name: string) => realpathSync(path.join(import.meta.dirname, '../../fixtures', name));

async function ctxOf(root: string, scope: CheckScope = { all: true }): Promise<AdapterContext<WebOptions>> {
  const config = await loadConfig(root);
  return { root, config, options: webOptionsSchema.parse(config.platforms.web?.options ?? {}), registry: await loadRegistry(root), specs: [], tier: 'pr', scope };
}

describe('the Tailwind check, slow', () => {
  it("judges an installed plugin's classes, loaded under the tool boundary", async () => {
    const root = fixture('web-tailwind-plugin');
    const units = await guardedSource(root, async () => tailwindUnits(await ctxOf(root)));
    const article = units.find((u) => u.unit === 'web:source:tailwind:src/Article.tsx');
    expect(article?.outcome, JSON.stringify(units.map((u) => [u.unit, u.outcome, u.detail]))).toBe('fail');
    expect(article!.findings.length).toBeGreaterThan(0);
    for (const f of article!.findings) {
      expect(f).toMatchObject({ rule: 'web/tailwind-utility-value', file: 'src/Article.tsx', line: 3, snippet: 'prose', symbol: 'Article' });
    }
  }, 120_000);

  // Measured for PR #16 round 4, 20 interleaved runs each on a dev Mac at load 7.7-9.0: origin/main median 237 ms (p90
  // 258), round 4 median 228 ms (p90 264). The budget is about twice that; never raise it to pass.
  it('keeps the scoped Tailwind check cheap: under 500 ms on the fixture, about twice the measured median', async () => {
    const root = fixture('web-tailwind');
    await tailwindUnits(await ctxOf(root)); // warm: the first run loads tailwindcss and the parsers once per process
    const ctx = await ctxOf(root, { all: false, files: ['src/components/Card.tsx'], components: [] });
    const start = performance.now();
    const units = await tailwindUnits(ctx);
    const ms = performance.now() - start;
    expect(units.map((u) => u.unit)).toEqual(['web:source:tailwind:src/components/Card.tsx']);
    expect(ms).toBeLessThan(500);
  }, 120_000);
});
