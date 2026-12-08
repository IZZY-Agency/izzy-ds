// W1 Next.js run (M3): a monorepo copy with the web app in app/ (packageDir "app", its own package.json, a root .git)
// got `NOT-RUN web:source:design-md`, because impeccable's lookup stops at app/package.json; a hand copy of DESIGN.md
// there went stale silently. The build now mirrors DESIGN.md into packageDir as a generated file. izzy-ds build, then
// izzy-ds check over the spec, freshness and source stages, with the real registered adapters. The token documents
// are the test/fixtures/tokens/basic test inputs (prefix fx); the app, its source file and the edits are test inputs.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runBuild } from '../../../src/build/run-build.js';
import { runCheck } from '../../../src/check/run.js';
import { planAdoptBaseline } from '../../../src/lifecycle/adopt/baseline.js';
import { PlanError } from '../../../src/lifecycle/plan/types.js';
import { loadConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { copyFixture } from '../../helpers/tokens-fixture.js';
import { STORED_CLI as CLI } from '../../lifecycle/helpers/printed.js';

let root: string;
// The home and its mirror are committed, as a team's repo holds them: the build rewrites a mirror that still holds the
// home's file as committed at HEAD (design-md/mirror.ts).
const commit = () => {
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, stdio: 'ignore' });
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', 'test input');
};
const check = () => runCheck({ root, tier: 'pr', scope: { all: true }, stages: ['spec', 'freshness', 'source'] }, { readOnly: true, env: {} });
const outcomes = (results: { unit: string; outcome: string }[], prefix: string) =>
  results.filter((r) => r.unit.startsWith(prefix)).map((r) => [r.unit, r.outcome]);

beforeAll(async () => {
  root = await copyFixture('basic');
  const write = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  };
  execFileSync('git', ['init', '-q'], { cwd: root });
  write('.gitignore', 'node_modules\n'); // the app's node_modules is a link to the kit's: never committed
  write('app/package.json', JSON.stringify({ name: 'izzy-ds-test-app', private: true, type: 'module' }));
  symlinkSync(path.join(packageRoot(), 'node_modules'), path.join(root, 'app/node_modules'), 'dir');
  const config = JSON.parse(readFileSync(path.join(root, '.izzy-ds/config.json'), 'utf8')) as Record<string, unknown> & { platforms: { web: { source: string[] } } };
  config.packageDir = 'app';
  config.platforms.web.source = ['app/src/**/*'];
  write('.izzy-ds/config.json', JSON.stringify(config, null, 2));
  write('app/src/a.css', '/* Test input */\n.a {\n  color: var(--fx-color-text-default);\n}\n');
  await runBuild(root, await loadConfig(root));
  commit();
}, 120_000);
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe('the generated DESIGN.md mirror in a web packageDir below the root', () => {
  it('gives impeccable the DESIGN.md context: no design-md not-run, the mirror fresh and accepted, exit 0', async () => {
    const report = await check();
    expect(outcomes(report.results, 'web:source:design-md')).toEqual([]);
    expect(readFileSync(path.join(root, 'app/DESIGN.md'))).toEqual(readFileSync(path.join(root, 'DESIGN.md')));
    expect(readFileSync(path.join(root, 'app/.impeccable/design.json'))).toEqual(readFileSync(path.join(root, '.impeccable/design.json')));
    expect(outcomes(report.results, 'core:freshness:app/')).toEqual([
      ['core:freshness:app/DESIGN.md', 'pass'],
      ['core:freshness:app/.impeccable/design.json', 'pass'],
    ]);
    expect(outcomes(report.results, 'web:source:')).toEqual([
      ['web:source:impeccable:app/src/a.css', 'pass'],
      ['web:source:stylelint:app/src/a.css', 'pass'],
    ]);
    expect(report.evaluation.exitCode).toBe(0);
  }, 120_000);

  it('fails freshness on the mirror when a token changes without a rebuild', async () => {
    const scale = path.join(root, 'tokens/foundation/scale.tokens.json');
    writeFileSync(scale, readFileSync(scale, 'utf8').replace('"3": { "$value": { "value": 12, "unit": "px" } }', '"3": { "$value": { "value": 13, "unit": "px" } }'));
    const report = await check();
    // review codex-1 F04: the package mirror is generated output the web check vouches for, so a stale one is an error,
    // never a finding a baseline could record
    const stale = report.results.find((r) => r.unit === 'core:freshness:app/DESIGN.md');
    expect(stale).toMatchObject({ outcome: 'error', findings: [], detail: `app/DESIGN.md is out of date; run ${CLI} build` });
    expect(outcomes(report.results, 'web:source:design-md')).toEqual([]);
    expect(report.evaluation.exitCode).toBe(2);
  }, 120_000);

  it("rebuilds over the mirror after the token change: it still held the home's committed bytes", async () => {
    await runBuild(root, await loadConfig(root));
    expect(readFileSync(path.join(root, 'app/DESIGN.md'))).toEqual(readFileSync(path.join(root, 'DESIGN.md')));
    commit();
  }, 120_000);

  it('fails freshness on a hand-edited mirror and mirrored sidecar, saying the build won\'t overwrite them, and only freshness', async () => {
    appendFileSync(path.join(root, 'app/DESIGN.md'), '\nEdited by hand: test input.\n');
    const sidecar = path.join(root, 'app/.impeccable/design.json');
    appendFileSync(sidecar, '\n'); // test input: a hand edit
    const report = await check();
    expect(outcomes(report.results, 'core:freshness:app/')).toEqual([
      ['core:freshness:app/DESIGN.md', 'error'],
      ['core:freshness:app/.impeccable/design.json', 'error'],
    ]);
    const detail = (unit: string) => report.results.find((r) => r.unit === unit)!.detail;
    expect(detail('core:freshness:app/DESIGN.md')).toBe(
      `app/DESIGN.md was edited by hand, so izzy-ds build won't overwrite it: move your changes into DESIGN.md, delete app/DESIGN.md, then run ${CLI} build`,
    );
    expect(detail('core:freshness:app/.impeccable/design.json')).toBe(
      `app/.impeccable/design.json was edited by hand, so izzy-ds build won't overwrite it: move your changes into .impeccable/design.json, delete app/.impeccable/design.json, then run ${CLI} build`,
    );
    expect(outcomes(report.results, 'core:freshness:DESIGN.md')).toEqual([['core:freshness:DESIGN.md', 'pass']]);
    expect(outcomes(report.results, 'web:source:design-md')).toEqual([]);
    expect(report.evaluation.exitCode).toBe(2);

    // review codex-1 F04: adopt --baseline never records the edited mirror: with web at observe, planning refuses over
    // the two error units and names them (the config edit is a test input, restored after)
    const configPath = path.join(root, '.izzy-ds/config.json');
    const config = readFileSync(configPath, 'utf8');
    const observing = JSON.parse(config) as { platforms: { web: { level: string } } };
    observing.platforms.web.level = 'observe';
    writeFileSync(configPath, JSON.stringify(observing, null, 2));
    try {
      const planning = planAdoptBaseline(root, { reason: 'Ana: test input', date: '2026-12-08' }, { env: {} });
      await expect(planning).rejects.toThrow(PlanError);
      await expect(planning).rejects.toThrow("the baseline can't be recorded while checks error: core:freshness:app/DESIGN.md, core:freshness:app/.impeccable/design.json.");
    } finally {
      writeFileSync(configPath, config);
    }
  }, 120_000);

  // Review codex-2 H03 and H05: the mirror (still edited by the test above) is vouched for only when its generated
  // content matches. A selection that leaves freshness out (source only; the edit tier with the mirror, or an unrelated
  // file, as its filter) reports the same error units the whole check gives, under the same ids, and the web stage
  // never reports the mirror a second time.
  it('fails every selection without freshness on the hand-edited mirror with the whole check\'s errors, once each', async () => {
    const selections: [string, Parameters<typeof runCheck>[0]][] = [
      ['--stage source', { root, tier: 'pr', scope: { all: true }, stages: ['source'] }],
      ['--tier edit --files app/DESIGN.md', { root, tier: 'edit', scope: { all: false, files: ['app/DESIGN.md'], components: [] } }],
      ['--tier edit --files app/.impeccable/design.json', { root, tier: 'edit', scope: { all: false, files: ['app/.impeccable/design.json'], components: [] } }],
      ['--tier edit --files app/src/a.css', { root, tier: 'edit', scope: { all: false, files: ['app/src/a.css'], components: [] } }],
      ['--tier edit --files README.md', { root, tier: 'edit', scope: { all: false, files: ['README.md'], components: [] } }],
    ];
    const whole = await check();
    const wanted = whole.results.filter((r) => r.unit.startsWith('core:freshness:app/')).map((r) => [r.unit, r.outcome, r.detail]);
    expect(wanted.map(([u]) => u)).toEqual(['core:freshness:app/DESIGN.md', 'core:freshness:app/.impeccable/design.json']);
    for (const [name, opts] of selections) {
      const report = await runCheck(opts, { readOnly: true, env: {} });
      const got = report.results.filter((r) => r.unit.startsWith('core:freshness:app/')).map((r) => [r.unit, r.outcome, r.detail]);
      expect(got, name).toEqual(wanted);
      expect(report.results.filter((r) => r.unit.startsWith('web:source:design-md:')).map((r) => r.unit), name).toEqual([]);
      expect(report.evaluation.exitCode, name).toBe(2);
    }
  }, 120_000);

  it('refuses to rebuild over the hand-edited mirror; once it is deleted, still fails any other copy impeccable would load', async () => {
    // PR #14 Codex (P1): the build never writes over a file it didn't write (design-md/mirror.ts)
    await expect(runBuild(root, await loadConfig(root))).rejects.toThrow(/^app\/(DESIGN\.md|\.impeccable\/design\.json) exists and isn't izzy-ds's mirror; /);
    rmSync(path.join(root, 'app/DESIGN.md'));
    rmSync(path.join(root, 'app/.impeccable/design.json'));
    await runBuild(root, await loadConfig(root));
    commit();
    writeFileSync(path.join(root, 'app/src/DESIGN.md'), '# A hand-written design system: test input\n');
    const report = await check();
    expect(outcomes(report.results, 'web:source:design-md')).toEqual([['web:source:design-md:app/src/DESIGN.md', 'fail']]);
    expect(report.results.find((r) => r.unit === 'web:source:design-md:app/src/DESIGN.md')!.findings[0]!.message).toBe(
      "app/src/DESIGN.md isn't generated by izzy-ds any more (or never was); delete it",
    );
    expect(outcomes(report.results, 'core:freshness:app/DESIGN.md')).toEqual([['core:freshness:app/DESIGN.md', 'pass']]);
  }, 120_000);

  it('a packageDir move (app → web) deletes nothing: the old mirror and its sidecar, identical to the home, are reported', async () => {
    rmSync(path.join(root, 'app/src/DESIGN.md'));
    const write = (rel: string, text: string) => {
      mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      writeFileSync(path.join(root, rel), text);
    };
    write('web/package.json', JSON.stringify({ name: 'izzy-ds-test-web', private: true, type: 'module' }));
    symlinkSync(path.join(packageRoot(), 'node_modules'), path.join(root, 'web/node_modules'), 'dir');
    write('web/src/a.css', '/* Test input */\n.a {\n  color: var(--fx-color-text-default);\n}\n');
    const configFile = path.join(root, '.izzy-ds/config.json');
    const config = JSON.parse(readFileSync(configFile, 'utf8')) as Record<string, unknown> & { platforms: { web: { source: string[] } } };
    config.packageDir = 'web';
    config.platforms.web.source = ['web/src/**/*'];
    writeFileSync(configFile, JSON.stringify(config, null, 2));
    const { removed } = await runBuild(root, await loadConfig(root));
    expect(removed).toEqual([]);
    expect(readFileSync(path.join(root, 'web/DESIGN.md'))).toEqual(readFileSync(path.join(root, 'DESIGN.md')));
    expect(readFileSync(path.join(root, 'app/DESIGN.md'))).toEqual(readFileSync(path.join(root, 'DESIGN.md'))); // identical, and kept
    expect(existsSync(path.join(root, 'app/.impeccable/design.json'))).toBe(true);
    const report = await check();
    expect(outcomes(report.results, 'web:source:design-md')).toEqual([
      ['web:source:design-md:app/.impeccable/design.json', 'fail'],
      ['web:source:design-md:app/DESIGN.md', 'fail'],
    ]);
    for (const rel of ['app/DESIGN.md', 'app/.impeccable/design.json']) {
      expect(report.results.find((r) => r.unit === `web:source:design-md:${rel}`)!.findings.map((f) => [f.rule, f.file, f.message])).toEqual([
        ['web/design-md-copy', rel, `${rel} isn't generated by izzy-ds any more (or never was); delete it`],
      ]);
    }
    expect(report.evaluation.exitCode).toBe(1);
  }, 120_000);
});
