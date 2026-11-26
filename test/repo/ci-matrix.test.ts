import { readFileSync } from 'node:fs';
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
