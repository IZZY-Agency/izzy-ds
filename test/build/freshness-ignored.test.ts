// The freshness check fails an output git ignores: CI checks out only what is committed, so an ignored output never
// reaches its freshness check (the brief of 2026-12-02: a project may ignore the output folder with a pattern like
// `*-dist`). The token fixture is test/fixtures/tokens/basic (prefix fx); every ignore file, repository and stub here
// is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkFreshness } from '../../src/build/freshness.js';
import { runBuild } from '../../src/build/run-build.js';
import { loadConfig, type Config } from '../../src/core/config.js';
import { OUTPUT_DIR } from '../../src/core/layout.js';
import type { Generator } from '../../src/core/seams.js';
import { createTokensGenerator } from '../../src/tokens/generator.js';
import { fixtureAdapter } from '../fixtures/tokens/fixture-output.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { git, isolateGit } from '../support/git.js';

let root: string;
let config: Config;
let gens: Generator[];
beforeEach(async () => {
  isolateGit();
  root = fs.realpathSync.native(await copyFixture('basic'));
  config = await loadConfig(root);
  gens = [createTokensGenerator(() => [fixtureAdapter])];
  await runBuild(root, config, gens);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const at = (rel: string) => path.join(root, rel);
const IN_FOLDER = [
  `${OUTPUT_DIR}/fixture/fixture-a-dark.css`,
  `${OUTPUT_DIR}/fixture/fixture-a-light.css`,
  `${OUTPUT_DIR}/fixture/fixture-b-dark.css`,
  `${OUTPUT_DIR}/fixture/fixture-b-light.css`,
  `${OUTPUT_DIR}/css/aliases.css`,
  `${OUTPUT_DIR}/registry.json`,
];
const ignoredMessage = (rel: string, rule: string) =>
  `${rel} is ignored by git (${rule}), so it can't be committed and CI's freshness check never sees it; change that rule so git no longer ignores ${rel}, then commit it`;
const ignoreFinding = (rel: string, rule: string) => ({ rule: 'core/ignored-output', scope: 'core', stage: 'freshness', file: rel, message: ignoredMessage(rel, rule) });

function repoWithIgnore(text: string): void {
  git(root, 'init', '-q', '-b', 'main');
  fs.writeFileSync(at('.gitignore'), text);
}

describe('checkFreshness: an output git ignores', () => {
  it('fails each ignored output, naming the rule; the outputs git keeps pass', async () => {
    repoWithIgnore('# a project rule (test input)\n*-dist/\n');
    const units = await checkFreshness(root, config, gens);
    for (const rel of IN_FOLDER) {
      expect(units.find((u) => u.unit === `core:freshness:${rel}`), rel).toEqual({
        unit: `core:freshness:${rel}`,
        scope: 'core',
        stage: 'freshness',
        outcome: 'fail',
        findings: [ignoreFinding(rel, '.gitignore:2: *-dist/')],
      });
    }
    expect(units.filter((u) => u.outcome === 'pass').map((u) => u.unit).sort()).toEqual(['core:freshness:.impeccable/design.json', 'core:freshness:DESIGN.md']);
    expect(units).toHaveLength(8);
  });

  it('a stale output git ignores carries both findings', async () => {
    repoWithIgnore('tokens-dist/css/\n');
    const rel = `${OUTPUT_DIR}/css/aliases.css`;
    fs.appendFileSync(at(rel), '/* edited (test input) */\n');
    const unit = (await checkFreshness(root, config, gens)).find((u) => u.unit === `core:freshness:${rel}`);
    expect(unit?.findings.map((f) => f.rule)).toEqual(['core/stale-output', 'core/ignored-output']);
    expect(unit?.findings[1]).toEqual(ignoreFinding(rel, '.gitignore:1: tokens-dist/css/'));
  });

  it('an output git tracks is never ignored, whatever the rules say', async () => {
    repoWithIgnore('*-dist/\n');
    git(root, 'add', '-f', OUTPUT_DIR);
    const units = await checkFreshness(root, config, gens);
    expect(units.map((u) => u.outcome)).toEqual(units.map(() => 'pass'));
  });

  it('outside a git repository nothing is ignored: the units are as before', async () => {
    fs.writeFileSync(at('.gitignore'), '*-dist/\n'); // test input: no repository reads it
    const units = await checkFreshness(root, config, gens);
    expect(units).toHaveLength(8);
    expect(units.map((u) => u.outcome)).toEqual(units.map(() => 'pass'));
  });

  it("a checked-elsewhere generator's output git ignores gets a unit of its own", async () => {
    repoWithIgnore('notes/\n');
    const elsewhere: Generator = { name: 'elsewhere-stub', checkedElsewhere: true, generate: async () => [{ path: 'notes/elsewhere.txt', contents: 'x\n' }] };
    const units = await checkFreshness(root, config, [...gens, elsewhere]);
    expect(units.find((u) => u.unit === 'core:freshness:notes/elsewhere.txt')).toEqual({
      unit: 'core:freshness:notes/elsewhere.txt',
      scope: 'core',
      stage: 'freshness',
      outcome: 'fail',
      findings: [ignoreFinding('notes/elsewhere.txt', '.gitignore:1: notes/')],
    });
    expect(units).toHaveLength(9);
  });

  it("when git can't say what it ignores, an error unit says so and the bytes are still compared", async () => {
    repoWithIgnore('*-dist/\n');
    fs.writeFileSync(at('.git/index'), 'not an index (test input)\n');
    const units = await checkFreshness(root, config, gens);
    expect(units.filter((u) => u.outcome === 'error')).toEqual([
      expect.objectContaining({ unit: 'core:freshness', outcome: 'error', detail: expect.stringMatching(/^git can't say which outputs it ignores: .*index/) }),
    ]);
    expect(units.filter((u) => u.outcome === 'pass')).toHaveLength(8);
  });
});
