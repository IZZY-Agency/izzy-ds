// W1 Next.js run (L5): with platforms.web.options.rendered set, compat required @playwright/test and
// @axe-core/playwright even for a run that selects no rendered stage, so the source units never ran. The token
// documents are the test/fixtures/tokens/basic test inputs (prefix fx); the project, its options and its source files
// below are test inputs too. Its node_modules links only the kit's source-stage tools, so Playwright isn't installed.
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runBuild } from '../../../src/build/run-build.js';
import { runCheck } from '../../../src/check/run.js';
import { loadConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import type { Stage } from '../../../src/core/types.js';
import { copyFixture } from '../../helpers/tokens-fixture.js';

let root: string;
const check = async (stages: Stage[]) =>
  (await runCheck({ root, tier: 'pr', scope: { all: true }, stages }, { readOnly: true, builds: true, env: {} })).results;
const units = (results: { unit: string; outcome: string }[], prefix: string) =>
  results.filter((r) => r.unit.startsWith(prefix)).map((r) => [r.unit, r.outcome]);

beforeAll(async () => {
  root = await copyFixture('basic');
  const write = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  };
  write('package.json', JSON.stringify({ name: 'izzy-ds-test-rendered-tools', private: true, type: 'module' }));
  mkdirSync(path.join(root, 'node_modules'));
  for (const tool of ['stylelint', 'stylelint-declaration-strict-value', 'impeccable']) {
    symlinkSync(path.join(packageRoot(), 'node_modules', tool), path.join(root, 'node_modules', tool), 'dir');
  }
  const config = JSON.parse(readFileSync(path.join(root, '.izzy-ds/config.json'), 'utf8')) as { platforms: { web: Record<string, unknown> } };
  config.platforms.web.source = ['src/**/*'];
  config.platforms.web.options = {
    rendered: { gallery: { kind: 'states-route', index: '/states', page: '/states/button' }, serve: ['npm', 'start'], baseUrl: 'http://localhost:3100' },
  };
  write('.izzy-ds/config.json', JSON.stringify(config, null, 2));
  write('src/a.css', '/* Test input */\n.a {\n  color: var(--fx-color-text-default);\n}\n');
  await runBuild(root, await loadConfig(root));
}, 120_000);
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe('the rendered tools under options.rendered', () => {
  it('are not required by a run that selects no rendered stage: its source units run', async () => {
    const results = await check(['spec', 'freshness', 'source']);
    expect(units(results, 'web:compat')).toEqual([]);
    expect(units(results, 'web:source:')).toEqual([
      ['web:source:impeccable:src/a.css', 'pass'],
      ['web:source:stylelint:src/a.css', 'pass'],
    ]);
  }, 120_000);

  it('are both required by a run that selects the rendered stage', async () => {
    const results = await check(['spec', 'freshness', 'source', 'rendered']);
    expect(results.filter((r) => r.unit.startsWith('web:compat')).map((r) => [r.unit, r.outcome, r.detail])).toEqual([
      ['web:compat:@axe-core/playwright', 'error', '@axe-core/playwright is not installed; compat.json requires 4.14.0; install it in .: npm install --save-dev --save-exact @axe-core/playwright@4.14.0'],
      ['web:compat:@playwright/test', 'error', '@playwright/test is not installed; compat.json requires 1.64.1; install it in .: npm install --save-dev --save-exact @playwright/test@1.64.1'],
    ]);
    expect(units(results, 'web:source:')).toEqual([]);
  }, 120_000);
});
