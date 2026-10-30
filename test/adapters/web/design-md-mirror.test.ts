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
import { loadConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { copyFixture } from '../../helpers/tokens-fixture.js';

let root: string;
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
  write('app/package.json', JSON.stringify({ name: 'izzy-ds-test-app', private: true, type: 'module' }));
  symlinkSync(path.join(packageRoot(), 'node_modules'), path.join(root, 'app/node_modules'), 'dir');
  const config = JSON.parse(readFileSync(path.join(root, '.izzy-ds/config.json'), 'utf8')) as Record<string, unknown> & { platforms: { web: { source: string[] } } };
  config.packageDir = 'app';
  config.platforms.web.source = ['app/src/**/*'];
  write('.izzy-ds/config.json', JSON.stringify(config, null, 2));
  write('app/src/a.css', '/* Test input */\n.a {\n  color: var(--fx-color-text-default);\n}\n');
  await runBuild(root, await loadConfig(root));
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
    const stale = report.results.find((r) => r.unit === 'core:freshness:app/DESIGN.md');
    expect(stale).toMatchObject({ outcome: 'fail' });
    expect(stale!.findings.map((f) => f.rule)).toEqual(['core/stale-output']);
    expect(outcomes(report.results, 'web:source:design-md')).toEqual([]);
    expect(report.evaluation.exitCode).toBe(1);
  }, 120_000);

  it('fails freshness on a hand-edited mirror and mirrored sidecar once rebuilt, and only freshness', async () => {
    await runBuild(root, await loadConfig(root));
    appendFileSync(path.join(root, 'app/DESIGN.md'), '\nEdited by hand: test input.\n');
    const sidecar = path.join(root, 'app/.impeccable/design.json');
    appendFileSync(sidecar, '\n'); // test input: a hand edit
    const report = await check();
    expect(outcomes(report.results, 'core:freshness:app/')).toEqual([
      ['core:freshness:app/DESIGN.md', 'fail'],
      ['core:freshness:app/.impeccable/design.json', 'fail'],
    ]);
    expect(outcomes(report.results, 'core:freshness:DESIGN.md')).toEqual([['core:freshness:DESIGN.md', 'pass']]);
    expect(outcomes(report.results, 'web:source:design-md')).toEqual([]);
    expect(report.evaluation.exitCode).toBe(1);
  }, 120_000);

  it('refuses to rebuild over the hand-edited mirror; once it is deleted, still fails any other copy impeccable would load', async () => {
    // PR #14 Codex (P1): the build never writes over a file it didn't write (design-md/mirror.ts)
    await expect(runBuild(root, await loadConfig(root))).rejects.toThrow(/^app\/(DESIGN\.md|\.impeccable\/design\.json) exists and isn't izzy-ds's mirror; /);
    rmSync(path.join(root, 'app/DESIGN.md'));
    rmSync(path.join(root, 'app/.impeccable/design.json'));
    await runBuild(root, await loadConfig(root));
    writeFileSync(path.join(root, 'app/src/DESIGN.md'), '# A hand-written design system: test input\n');
    const report = await check();
    expect(outcomes(report.results, 'web:source:design-md')).toEqual([['web:source:design-md:app/src/DESIGN.md', 'fail']]);
    expect(outcomes(report.results, 'core:freshness:app/DESIGN.md')).toEqual([['core:freshness:app/DESIGN.md', 'pass']]);
  }, 120_000);

  it('a packageDir move (app → web) removes the old mirror files the build still owns, and keeps and reports an edited one', async () => {
    rmSync(path.join(root, 'app/src/DESIGN.md'));
    appendFileSync(path.join(root, 'app/DESIGN.md'), '\nThe team wrote this: test input.\n');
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
    const scale = path.join(root, 'tokens/foundation/scale.tokens.json');
    writeFileSync(scale, readFileSync(scale, 'utf8').replace('"3": { "$value": { "value": 13, "unit": "px" } }', '"3": { "$value": { "value": 14, "unit": "px" } }'));
    const { removed, kept } = await runBuild(root, await loadConfig(root));
    expect(readFileSync(path.join(root, 'web/DESIGN.md'))).toEqual(readFileSync(path.join(root, 'DESIGN.md')));
    expect([removed, kept]).toEqual([['app/.impeccable/design.json'], ['app/DESIGN.md']]);
    expect(existsSync(path.join(root, 'app/.impeccable/design.json'))).toBe(false);
    expect(existsSync(path.join(root, 'app/DESIGN.md'))).toBe(true);
    const report = await check();
    const old = report.results.find((r) => r.unit === 'web:source:design-md:app/DESIGN.md');
    expect(old).toMatchObject({ outcome: 'fail' });
    expect(old!.findings[0]).toMatchObject({ rule: 'web/design-md-copy', message: "app/DESIGN.md isn't generated by izzy-ds and differs from DESIGN.md; delete it" });
    expect(outcomes(report.results, 'web:source:design-md')).toEqual([['web:source:design-md:app/DESIGN.md', 'fail']]);
    expect(report.evaluation.exitCode).toBe(1);
  }, 120_000);
});
