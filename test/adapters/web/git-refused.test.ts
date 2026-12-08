// When git refuses the repo (dubious ownership: the checkout belongs to another user, as in a CI container), izzy-ds
// can't check that no tool is committed under node_modules, so it fails closed: one actionable error unit for the web
// platform, not one refusal per tool. The token documents are the test/fixtures/tokens/basic test inputs; the package
// links and source file below are test inputs too, and git's own test switch, with the machine's git config set aside
// (test/helpers/git-ownership.ts), stands in for another owner.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runBuild } from '../../../src/build/run-build.js';
import { runCheck } from '../../../src/check/run.js';
import { loadConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { simulateDubiousOwnership } from '../../helpers/git-ownership.js';
import { copyFixture } from '../../helpers/tokens-fixture.js';

let root: string;
beforeAll(async () => {
  root = await copyFixture('basic');
  const write = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  };
  write('package.json', JSON.stringify({ name: 'izzy-ds-test-git-refused', private: true, type: 'module' }));
  // the project's tools, installed in its own node_modules (links to the kit's, as a package manager's would be)
  mkdirSync(path.join(root, 'node_modules'));
  for (const name of ['stylelint', 'stylelint-declaration-strict-value', 'impeccable']) {
    symlinkSync(path.join(packageRoot(), 'node_modules', name), path.join(root, 'node_modules', name), 'dir');
  }
  const config = JSON.parse(readFileSync(path.join(root, '.izzy-ds/config.json'), 'utf8')) as { platforms: { web: { source: string[] } } };
  config.platforms.web.source = ['src/**/*'];
  write('.izzy-ds/config.json', JSON.stringify(config, null, 2));
  write('src/a.css', '/* Test input */\n.a {\n  color: var(--fx-color-text-default);\n}\n');
  await runBuild(root, await loadConfig(root));
  execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' });
}, 120_000);
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe('izzy-ds check in a repo git refuses to read', () => {
  it('gives one web error unit that says what to do, and runs no web stage', async () => {
    const restore = simulateDubiousOwnership();
    let report;
    try {
      report = await runCheck({ root, tier: 'pr', scope: { all: true }, stages: ['source'] }, { readOnly: true, env: {} });
    } finally {
      restore();
    }
    const at = realpathSync(root);
    expect(report.results.filter((r) => r.scope === 'web')).toEqual([
      {
        unit: 'web:compat',
        scope: 'web',
        stage: 'source',
        outcome: 'error',
        findings: [],
        detail: `git refuses to read this repository (it is owned by another user); izzy-ds needs git to check that no tool is committed under node_modules — if this checkout is yours, run: git config --global --add safe.directory ${at}`,
      },
    ]);
    expect(report.evaluation.exitCode).toBe(2);
  }, 120_000);
});

// A refusal that belongs to one tool is that tool's compat error, `web:compat:<tool>`, beside its other compat errors
// (missing, wrong version), with its own baseline identity; one that belongs to no single tool (git refusing the repo,
// above) stays `web:compat`.
describe('izzy-ds check with a tool committed to git', () => {
  it('gives that tool its own compat error unit, naming the way out, and runs no web stage', async () => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    git('add', '-f', 'node_modules/stylelint'); // test input: the link to the tool, committed (as a pull request could)
    let report;
    try {
      report = await runCheck({ root, tier: 'pr', scope: { all: true }, stages: ['source'] }, { readOnly: true, env: {} });
    } finally {
      git('rm', '-q', '--cached', 'node_modules/stylelint');
    }
    expect(report.results.filter((r) => r.scope === 'web')).toEqual([
      {
        unit: 'web:compat:stylelint',
        scope: 'web',
        stage: 'source',
        outcome: 'error',
        findings: [],
        detail: "izzy-ds won't load stylelint: node_modules/stylelint is committed to git (code there could run while checks run); untrack it with git rm -r --cached ':(top)node_modules/stylelint', then delete node_modules/stylelint and reinstall your dependencies",
      },
    ]);
    expect(report.evaluation.exitCode).toBe(2);
  }, 120_000);
});
