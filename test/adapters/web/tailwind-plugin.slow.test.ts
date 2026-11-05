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

  // PR #16 round 14, row 5: the least of three scoped runs, each in wall time and in this thread's CPU time. Most of a
  // run's CPU is the compile child's (about 450 ms of it, against this thread's 20), which this thread's clock can't
  // see, so the wall time stays the budget, and the least of three leaves out a run another test file slowed. CI's
  // median is about 380 ms (this Mac's 290 for the least of three, times the 1.3 CI/Mac ratio of the test's whole
  // duration in four CI runs), and a single run once took 530 ms there; the budgets are about twice the CI medians.
  // Never raise them to pass.
  it('keeps the scoped Tailwind check cheap: the least of three runs under 750 ms, its own thread under 80 ms of CPU', async () => {
    const root = fixture('web-tailwind');
    await tailwindUnits(await ctxOf(root)); // warm: the first run loads tailwindcss and the parsers once per process
    const ctx = await ctxOf(root, { all: false, files: ['src/components/Card.tsx'], components: [] });
    const cpu = () => {
      const { user, system } = process.threadCpuUsage();
      return (user + system) / 1000;
    };
    const wall: number[] = [];
    const own: number[] = [];
    for (let i = 0; i < 3; i++) {
      const [w, c] = [performance.now(), cpu()];
      const units = await tailwindUnits(ctx);
      wall.push(performance.now() - w);
      own.push(cpu() - c);
      expect(units.map((u) => u.unit)).toEqual(['web:source:tailwind:src/components/Card.tsx']);
    }
    expect(Math.min(...wall), JSON.stringify({ wall, own })).toBeLessThan(750);
    expect(Math.min(...own), JSON.stringify({ wall, own })).toBeLessThan(80);
  }, 120_000);
});
