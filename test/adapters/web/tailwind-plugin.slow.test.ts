// Plan 4 Task 22, slow: an installed Tailwind plugin (`@plugin "@tailwindcss/typography"`) loads under the tool
// boundary and its raw values are judged; and the scoped run's Tailwind check stays cheap. Needs
// `npm ci --prefix test/fixtures/web-tailwind-plugin`. Both fixtures are test inputs (see their README.md files).
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { loadConfig } from '../../../src/core/config.js';
import { loadRegistry } from '../../../src/core/registry.js';
import type { CheckScope } from '../../../src/core/seams.js';
import { webOptionsSchema, type WebOptions } from '../../../src/adapters/web/options.js';
import { tailwindUnits } from '../../../src/adapters/web/source/tailwind-judge.js';
import { guardedSource } from '../../../src/adapters/web/tool-guard.js';
import { logCost, measured } from '../../helpers/cpu.js';
import { tempDir } from '../../helpers/temp.js';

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

  // PR #16 round 15, row 7: a scoped run's cost is CPU time, this thread's and its compile child's, the least of three
  // runs. Most of it is the child's, which this thread's clock can't see, so the child reports its own: the test starts
  // it with test/helpers/child-cpu.mjs preloaded (NODE_OPTIONS), which writes the child's whole process CPU time before
  // each answer (the earlier comment's 450 ms, checked: about 330 ms here, every thread of the child, against this
  // thread's 15). This Mac's median is 332 ms; CI's most in run 43504684526 (67a5bfa) was 415.5 ms, and the bound, set
  // at about twice CI's estimated median, is over 2.5 times that, so it stays (test/helpers/cpu.ts). The wall time is
  // only a hang guard, over five times CI's wall median (282.6 ms in that run). Never raise either to pass.
  it("keeps the scoped Tailwind check cheap: the least of three runs, in this thread's and the compile child's CPU time", async () => {
    const root = fixture('web-tailwind');
    const dir = tempDir('izzy-ds-test-child-cpu-');
    const saved = { options: process.env.NODE_OPTIONS, dir: process.env.IZZY_DS_TEST_CHILD_CPU };
    process.env.IZZY_DS_TEST_CHILD_CPU = dir;
    process.env.NODE_OPTIONS = `${saved.options ?? ''} --import=${pathToFileURL(path.join(import.meta.dirname, '../../helpers/child-cpu.mjs')).href}`.trim();
    // what the children have reported, one file each: the CPU ms each had spent by its last answer
    const reports = () => readdirSync(dir).map((f) => (JSON.parse(readFileSync(path.join(dir, f), 'utf8')) as { cpu: number }).cpu);
    try {
      await tailwindUnits(await ctxOf(root)); // warm: the first run loads tailwindcss and the parsers once per process
      const ctx = await ctxOf(root, { all: false, files: ['src/components/Card.tsx'], components: [] });
      const runs: { cpu: number; own: number; child: number; wall: number }[] = [];
      for (let i = 0; i < 3; i++) {
        const before = reports();
        const m = await measured(() => tailwindUnits(ctx));
        expect(m.value.map((u) => u.unit)).toEqual(['web:source:tailwind:src/components/Card.tsx']);
        const after = reports();
        // each run starts one compile child, and it reported
        expect(after.length, 'a compile child per run, each reporting its CPU time').toBe(before.length + 1);
        const child = after.reduce((a, b) => a + b, 0) - before.reduce((a, b) => a + b, 0);
        expect(child).toBeGreaterThan(0);
        runs.push({ cpu: m.cpu + child, own: m.cpu, child, wall: m.wall });
      }
      const cpu = Math.min(...runs.map((r) => r.cpu));
      const wall = Math.min(...runs.map((r) => r.wall));
      logCost('tailwind: the scoped check', { cpu, wall, cpus: runs.map((r) => r.cpu), own: runs.map((r) => r.own), child: runs.map((r) => r.child), walls: runs.map((r) => r.wall) });
      expect(cpu, JSON.stringify(runs)).toBeLessThan(1750);
      expect(wall, JSON.stringify(runs)).toBeLessThan(3000);
    } finally {
      if (saved.options === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = saved.options;
      if (saved.dir === undefined) delete process.env.IZZY_DS_TEST_CHILD_CPU;
      else process.env.IZZY_DS_TEST_CHILD_CPU = saved.dir;
    }
  }, 120_000);
});
