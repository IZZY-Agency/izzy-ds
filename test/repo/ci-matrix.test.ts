import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// This repo's own CI (Plan 3 Task 3): the node job runs on Linux and Windows; the Windows leg runs only the suites
// that cover the code a Windows user runs (core, lifecycle, cli).
interface Step {
  run?: string;
}
interface Job {
  'runs-on'?: string;
  strategy?: { 'fail-fast'?: boolean; matrix?: { include?: unknown } };
  steps?: Step[];
}

describe('.github/workflows/ci.yml', () => {
  const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as { jobs: Record<string, Job> };
  const node = ci.jobs.node!;

  it('runs the node job on a matrix of ubuntu-latest and windows-latest', () => {
    expect(node['runs-on']).toBe('${{ matrix.os }}');
    expect(node.strategy?.matrix?.include).toEqual([
      { os: 'ubuntu-latest', test: 'npm test' },
      { os: 'windows-latest', test: 'npx vitest run test/core test/lifecycle test/cli' },
    ]);
  });

  it("never cancels one leg when the other fails (fail-fast: false), so each leg's result is seen", () => {
    expect(node.strategy?.['fail-fast']).toBe(false);
  });

  it("runs the matrix leg's tests, and typechecks and builds on both", () => {
    const runs = (node.steps ?? []).map((s) => s.run).filter((r): r is string => r !== undefined);
    expect(runs).toContain('${{ matrix.test }}');
    expect(runs).toContain('npm run typecheck');
    expect(runs).toContain('npm run build');
    expect(runs).not.toContain('npm test');
  });
});

// The Windows leg's suites resolve paths the way the product does. The JS realpathSync keeps a Windows 8.3 short name
// (C:\Users\RUNNER~1), the native one the product uses gives the long name, so a test comparing the two spellings fails
// only on Windows (PR #21, twice).
describe('the suites the Windows leg runs', () => {
  it('resolve real paths with realpathSync.native, as the product does', () => {
    const found: string[] = [];
    for (const dir of ['test/core', 'test/lifecycle', 'test/cli'])
      for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !/\.(ts|mts|mjs)$/.test(entry.name)) continue;
        const file = path.join(entry.parentPath, entry.name);
        readFileSync(file, 'utf8')
          .split('\n')
          .forEach((line, i) => {
            if (/\brealpathSync\(/.test(line)) found.push(`${file}:${i + 1}`);
          });
      }
    expect(found).toEqual([]);
  });
});
