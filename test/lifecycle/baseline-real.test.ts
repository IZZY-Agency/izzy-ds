// `adopt --baseline` over real checks (Plan 3 Task 23): the registered web adapter, the kit's own tools and real
// findings; nothing is stubbed. The project is a copy of two real fixtures, built by the real `izzy-ds build`: the token
// source of test/fixtures/tokens/basic and the web sources of test/fixtures/web-source (needs `npm run build`, as every
// real stylelint run does). Test inputs: both levels at observe, legacy.sass and legacy.styl left out (syntaxes izzy-ds
// can't check: error units, over which no baseline is recorded), and a gap for the rendered stage, which the project
// sets up no gallery for.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runBuild } from '../../src/build/run-build.js';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { BASELINE_PATH, parseBaseline } from '../../src/check/baseline.js';
import { runCheck } from '../../src/check/run.js';
import { CONFIG_PATH, loadConfig } from '../../src/core/config.js';
import { packageRoot } from '../../src/core/package-root.js';
import { planAdoptBaseline } from '../../src/lifecycle/adopt/baseline.js';
import { planLevelChange } from '../../src/lifecycle/adopt/levels.js';
import { writePlan } from '../../src/lifecycle/plan/plan-file.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { fakeIO } from '../support/repo.js';
import { fakeRunner } from './helpers/apply-fixture.js';

const DATE = '2026-10-26'; // test input
const REASON = 'Sergey: adopting the web source'; // test input
const GAP = { unit: 'web:rendered:setup', reason: 'Ana: no gallery yet' }; // test input

let root: string;
let env: NodeJS.ProcessEnv;
const whole = (readOnly: boolean) => runCheck({ root, tier: 'pr', scope: { all: true } }, { readOnly, builds: true, env });

beforeAll(async () => {
  if (process.platform === 'win32') return; // the tests below are skipped there
  root = await copyFixture('basic');
  env = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };
  const web = path.join(packageRoot(), 'test/fixtures/web-source');
  fs.cpSync(path.join(web, 'src'), path.join(root, 'src'), { recursive: true, filter: (from) => !/[\\/]legacy\.(sass|styl)$/.test(from) });
  fs.copyFileSync(path.join(web, 'package.json'), path.join(root, 'package.json'));
  fs.symlinkSync(path.join(packageRoot(), 'node_modules'), path.join(root, 'node_modules'), 'junction');
  const file = path.join(root, CONFIG_PATH);
  const webConfig = (JSON.parse(fs.readFileSync(path.join(web, CONFIG_PATH), 'utf8')) as { platforms: { web: { source: string[]; generated: string[]; options: object } } }).platforms.web;
  const config = JSON.parse(fs.readFileSync(file, 'utf8')) as { core: { level: string }; platforms: { web: object } };
  config.core.level = 'observe';
  config.platforms.web = { ...webConfig, level: 'observe', gaps: [GAP] };
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
  await runBuild(root, await loadConfig(root));
}, 120_000);
afterAll(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

// Not on Windows: there this project's real check ends with the error unit `web:source:impeccable: impeccable's native
// engine for windows-x64 isn't installed` (issue #90: the web adapter's own suites don't run on Windows in CI, and this
// project borrows the repository's node_modules through a junction), and no baseline is recorded over an error unit.
describe.skipIf(process.platform === 'win32')('adopt --baseline over a real check', { timeout: 300_000 }, () => {
  it('records a baseline the real parser accepts, after which the next real check at baseline passes and a raise reads its report', async () => {
    const before = await whole(true);
    // no baseline is recorded over an error unit, so a unit that errors here is named with its reason
    expect(before.results.filter((r) => r.outcome === 'error').map((r) => `${r.unit}: ${r.detail ?? ''}`)).toEqual([]);
    expect(before.findings.length).toBeGreaterThan(0);

    const plan = await planAdoptBaseline(root, { reason: REASON, date: DATE }, { env });
    expect(plan.conflicts).toEqual([]);
    await writePlan(root, plan, env, { cwd: root });
    const io = fakeIO(root, env);
    expect(await applyCommand({}, io, { confirm: { isTTY: false, confirm: async () => '' }, runner: fakeRunner().runner })).toBe(0);

    const baseline = parseBaseline(fs.readFileSync(path.join(root, BASELINE_PATH), 'utf8'));
    expect(new Set(baseline.entries.map((e) => e.id))).toEqual(new Set(before.findings.map((f) => f.id)));
    const config = await loadConfig(root);
    expect([config.core.level, config.platforms.web?.level]).toEqual(['baseline', 'baseline']);

    const after = await whole(false); // not read-only: this writes the last full report the next test reads
    expect(after.evaluation).toMatchObject({ exitCode: 0, newFindings: [], errors: [], blockingFails: [], blockingNotRun: [] });
    expect(after.findings).toHaveLength(before.findings.length);

    // then the real last report that check wrote is read for a raise to strict, which refuses on the rendered unit that
    // did not run (one lifecycle: review 1 B16, the second step needs the first's baseline and report)
    const raise = planLevelChange(root, { scope: 'web', to: 'strict', reason: REASON, date: DATE }, { env });
    await expect(raise).rejects.toThrow(`web isn't ready for strict: not-run: ${GAP.unit}. Next:`);
  });
});

// review 1 B03: through the real check, which may report a baseline it cannot read as a unit instead of throwing
describe('adopt --level over a real check, with a folder where the baseline goes', { timeout: 300_000 }, () => {
  it('refuses a core and a platform raise, naming the repair', async () => {
    const at = await copyFixture('basic');
    try {
      const file = path.join(at, CONFIG_PATH);
      const config = JSON.parse(fs.readFileSync(file, 'utf8')) as { core: { level: string }; platforms: { web: { level: string } } };
      config.core.level = 'baseline';
      config.platforms.web.level = 'baseline';
      fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
      await runBuild(at, await loadConfig(at));
      fs.mkdirSync(path.join(at, BASELINE_PATH), { recursive: true });
      const user = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };
      for (const scope of ['core', 'web'] as const) {
        await expect(planLevelChange(at, { scope, to: 'strict', reason: REASON, date: DATE }, { env: user })).rejects.toThrow(`${BASELINE_PATH} is there but doesn't load (`);
      }
    } finally {
      fs.rmSync(at, { recursive: true, force: true });
    }
  });
});
