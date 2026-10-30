// The W1 acceptance test (Plan 4 Task 16; the Plan 1 Task 10 note): izzy-ds build, then izzy-ds check over the spec,
// freshness and source stages, with the real registered adapters and core checks. The token documents are the
// test/fixtures/tokens/basic test inputs (prefix fx); the web source files below are test inputs too.
import { appendFileSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runBuild } from '../../../src/build/run-build.js';
import { runCheck } from '../../../src/check/run.js';
import { loadConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import type { CheckUnitResult } from '../../../src/core/types.js';
import { copyFixture } from '../../helpers/tokens-fixture.js';

let root: string;
const check = () => runCheck({ root, tier: 'pr', scope: { all: true }, stages: ['spec', 'freshness', 'source'] }, { readOnly: true, env: {} });
const pairs = (results: CheckUnitResult[], prefix: string) =>
  results.filter((r) => r.unit.startsWith(prefix)).map((r) => [r.unit, r.outcome]).sort((a, b) => (a[0]! < b[0]! ? -1 : 1));

beforeAll(async () => {
  root = await copyFixture('basic');
  const write = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  };
  // the web project: its own package.json, the kit's packages, and source files that use registry tokens
  write('package.json', JSON.stringify({ name: 'izzy-ds-test-w1', private: true, type: 'module' }));
  symlinkSync(path.join(packageRoot(), 'node_modules'), path.join(root, 'node_modules'), 'dir');
  const config = JSON.parse(readFileSync(path.join(root, '.izzy-ds/config.json'), 'utf8')) as { platforms: { web: { source: string[] } } };
  config.platforms.web.source = ['src/**/*'];
  write('.izzy-ds/config.json', JSON.stringify(config, null, 2));
  write('src/a.css', '/* Test input */\n.a {\n  color: var(--fx-color-text-default);\n  padding: var(--legacy-gap);\n}\n');
  write('src/Card.tsx', "// Test input\nexport const Card = () => <div style={{ color: 'var(--fx-color-text-default)' }} />;\n");
  await runBuild(root, await loadConfig(root));
}, 120_000);
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe('izzy-ds check after izzy-ds build, with the registered web adapter', () => {
  let results: CheckUnitResult[];
  let exitCode: number;
  beforeAll(async () => {
    const report = await check();
    results = report.results;
    exitCode = report.evaluation.exitCode;
  }, 120_000);

  it('passes the token source, every fresh output and the contrast pairs', () => {
    expect(pairs(results, 'core:tokens:')).toEqual([['core:tokens:source', 'pass']]);
    const fresh = pairs(results, 'core:freshness');
    expect(fresh.map(([u]) => u)).toEqual(expect.arrayContaining(['core:freshness:dist/css/tokens.css', 'core:freshness:dist/css/themes.json', 'core:freshness:dist/registry.json', 'core:freshness:DESIGN.md']));
    expect(fresh.every(([, o]) => o === 'pass')).toBe(true);
    const contrast = pairs(results, 'core:contrast');
    expect(contrast.length).toBeGreaterThan(0);
    expect(contrast.every(([, o]) => o === 'pass')).toBe(true);
  });

  it('runs the web source stage on the project files', () => {
    expect(pairs(results, 'web:source:')).toEqual([
      ['web:source:impeccable:src/Card.tsx', 'pass'],
      ['web:source:impeccable:src/a.css', 'pass'],
      ['web:source:stylelint:src/a.css', 'pass'],
      ['web:source:templates:src/Card.tsx', 'pass'],
    ]);
  });

  it('exits 0', () => {
    expect(results.filter((r) => r.outcome === 'error' || r.outcome === 'not-run')).toEqual([]);
    expect(exitCode).toBe(0);
  });

  it('fails freshness once a generated file is edited', async () => {
    appendFileSync(path.join(root, 'dist/css/tokens.css'), '/* edited by hand: test input */\n');
    const report = await check();
    expect(report.results.filter((r) => r.unit.startsWith('core:freshness') && r.outcome !== 'pass').map((r) => [r.unit, r.outcome, r.findings.map((f) => f.rule)])).toEqual([
      ['core:freshness:dist/css/tokens.css', 'fail', ['core/stale-output']],
    ]);
    expect(report.evaluation.exitCode).toBe(1);
  }, 120_000);
});
