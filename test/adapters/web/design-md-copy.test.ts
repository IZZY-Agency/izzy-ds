// W1 Next.js run (M3): a hand copy of DESIGN.md in impeccable's lookup went stale silently, and impeccable judged drift
// against it. izzy-ds build, then izzy-ds check over the spec, freshness and source stages, with the real registered
// adapters. The token documents are the test/fixtures/tokens/basic test inputs (prefix fx); the source file and the
// token edit below are test inputs too.
import { copyFileSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runBuild } from '../../../src/build/run-build.js';
import { runCheck } from '../../../src/check/run.js';
import { loadConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { copyFixture } from '../../helpers/tokens-fixture.js';

let root: string;
const check = () => runCheck({ root, tier: 'pr', scope: { all: true }, stages: ['spec', 'freshness', 'source'] }, { readOnly: true, env: {} });
const build = async () => runBuild(root, await loadConfig(root));

beforeAll(async () => {
  root = await copyFixture('basic');
  const write = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  };
  write('package.json', JSON.stringify({ name: 'izzy-ds-test-design-md-copy', private: true, type: 'module' }));
  symlinkSync(path.join(packageRoot(), 'node_modules'), path.join(root, 'node_modules'), 'dir');
  const config = JSON.parse(readFileSync(path.join(root, '.izzy-ds/config.json'), 'utf8')) as { platforms: { web: { source: string[] } } };
  config.platforms.web.source = ['src/**/*'];
  write('.izzy-ds/config.json', JSON.stringify(config, null, 2));
  write('src/a.css', '/* Test input */\n.a {\n  color: var(--fx-color-text-default);\n}\n');
  await build();
}, 120_000);
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe('a DESIGN.md impeccable would load in place of the generated one', () => {
  it('passes while it is byte-identical to the generated DESIGN.md', async () => {
    copyFileSync(path.join(root, 'DESIGN.md'), path.join(root, 'src/DESIGN.md'));
    const report = await check();
    expect(report.results.filter((r) => r.unit.startsWith('web:source:design-md')).map((r) => [r.unit, r.outcome])).toEqual([
      ['web:source:design-md:src/DESIGN.md', 'pass'],
    ]);
    expect(report.evaluation.exitCode).toBe(0);
  }, 120_000);

  it('fails once a token changes and the build regenerates only the real one', async () => {
    const scale = path.join(root, 'tokens/foundation/scale.tokens.json');
    writeFileSync(scale, readFileSync(scale, 'utf8').replace('"3": { "$value": { "value": 12, "unit": "px" } }', '"3": { "$value": { "value": 13, "unit": "px" } }'));
    await build();
    expect(readFileSync(path.join(root, 'DESIGN.md'), 'utf8')).not.toBe(readFileSync(path.join(root, 'src/DESIGN.md'), 'utf8'));
    const report = await check();
    const unit = report.results.find((r) => r.unit === 'web:source:design-md:src/DESIGN.md');
    expect(unit).toMatchObject({ outcome: 'fail', scope: 'web', stage: 'source' });
    expect(unit!.findings).toHaveLength(1);
    expect(unit!.findings[0]).toMatchObject({
      rule: 'web/design-md-copy',
      scope: 'web',
      stage: 'source',
      file: 'src/DESIGN.md',
      message: 'src/DESIGN.md differs from the generated DESIGN.md; impeccable would judge against it; delete it or regenerate',
    });
    expect(report.evaluation.exitCode).toBe(1);
  }, 120_000);
});
