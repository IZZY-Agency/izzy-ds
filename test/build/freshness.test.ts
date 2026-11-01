// Token documents, names, config and generator stubs in this suite are test inputs: the fixture under
// test/fixtures/tokens/basic (prefix fx, brands fixture-a and fixture-b) and the stubs below. None is a real brand.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkFreshness, freshnessCheck } from '../../src/build/freshness.js';
import { runBuild } from '../../src/build/run-build.js';
import { coreChecks } from '../../src/check/core-checks.js';
import { loadConfig, type Config } from '../../src/core/config.js';
import { REGISTRY_PATH } from '../../src/core/registry.js';
import type { CoreCheckContext, Generator } from '../../src/core/seams.js';
import { SOURCE_INVALID } from '../../src/tokens/check-support.js';
import { createTokensGenerator } from '../../src/tokens/generator.js';
import { RESOLVER_PATH } from '../../src/tokens/resolver.js';
import { tokenSourceCheck } from '../../src/tokens/source-check.js';
import { fixtureAdapter } from '../fixtures/tokens/fixture-output.js';
import { mkfifo, noFifos, releaseFifos } from '../helpers/fifo.js';
import { copyFixture } from '../helpers/tokens-fixture.js';

const SIDECAR = '.impeccable/design.json';
const EIGHT = [
  'dist/fixture/fixture-a-dark.css',
  'dist/fixture/fixture-a-light.css',
  'dist/fixture/fixture-b-dark.css',
  'dist/fixture/fixture-b-light.css',
  'dist/css/aliases.css',
  'dist/registry.json',
  'DESIGN.md',
  SIDECAR,
];

let root: string;
let config: Config;
let gens: Generator[];
beforeEach(async () => {
  root = await copyFixture('basic');
  config = await loadConfig(root);
  gens = [createTokensGenerator(() => [fixtureAdapter])];
  await runBuild(root, config, gens);
});
afterEach(() => {
  vi.restoreAllMocks();
  releaseFifos();
  fs.rmSync(root, { recursive: true, force: true });
});

const at = (rel: string) => path.join(root, rel);
const readJson = (rel: string): Record<string, any> => JSON.parse(fs.readFileSync(at(rel), 'utf8'));
const unitOf = (units: Awaited<ReturnType<typeof checkFreshness>>, rel: string) => units.find((u) => u.unit === `core:freshness:${rel}`);

describe('checkFreshness', () => {
  // A FIFO's open waits for a writer: the check must report it, not hang on it.
  it.skipIf(noFifos)('reports a FIFO at DESIGN.md without blocking', { timeout: 3000 }, async () => {
    fs.rmSync(at('DESIGN.md'));
    mkfifo(at('DESIGN.md'));
    const units = await checkFreshness(root, config, gens);
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ unit: 'core:freshness', outcome: 'error' });
    expect(units[0]!.detail).toBe('"DESIGN.md" is not a regular file (a FIFO, socket or device)');
  });

  it('all pass right after a build', async () => {
    const units = await checkFreshness(root, config, gens);
    expect(units.map((u) => u.unit)).toEqual(EIGHT.map((p) => `core:freshness:${p}`));
    expect(units.every((u) => u.outcome === 'pass' && u.scope === 'core' && u.stage === 'freshness' && u.findings.length === 0)).toBe(true);
  });

  it('an edited registry fails one unit', async () => {
    fs.appendFileSync(at('dist/registry.json'), ' ');
    const units = await checkFreshness(root, config, gens);
    expect(units.filter((u) => u.outcome !== 'pass').map((u) => u.unit)).toEqual(['core:freshness:dist/registry.json']);
    expect(unitOf(units, 'dist/registry.json')).toMatchObject({
      outcome: 'fail',
      findings: [
        { rule: 'core/stale-output', scope: 'core', stage: 'freshness', file: 'dist/registry.json', message: 'dist/registry.json is out of date; run izzy-ds build' },
      ],
    });
  });

  it('a deleted DESIGN.md fails as missing', async () => {
    fs.rmSync(at('DESIGN.md'));
    const units = await checkFreshness(root, config, gens);
    expect(unitOf(units, 'DESIGN.md')).toMatchObject({
      outcome: 'fail',
      findings: [{ rule: 'core/stale-output', file: 'DESIGN.md', message: 'DESIGN.md is missing; run izzy-ds build' }],
    });
  });

  it('editing only DESIGN.md prose still passes', async () => {
    fs.appendFileSync(at('DESIGN.md'), '\nMore prose.\n');
    expect(unitOf(await checkFreshness(root, config, gens), 'DESIGN.md')!.outcome).toBe('pass');
  });

  it('editing only DESIGN.md frontmatter fails', async () => {
    const text = fs.readFileSync(at('DESIGN.md'), 'utf8');
    fs.writeFileSync(at('DESIGN.md'), text.replace('---\n', '---\nzzz: 1\n'));
    expect(unitOf(await checkFreshness(root, config, gens), 'DESIGN.md')!.outcome).toBe('fail');
  });

  it("editing only the sidecar's components, narrative or formatting still passes", async () => {
    const x = readJson(SIDECAR);
    fs.writeFileSync(at(SIDECAR), JSON.stringify({ ...x, components: [{ name: 'Button' }], narrative: { note: 'n' }, generatedAt: '2026-10-30T00:00:00Z' }));
    const units = await checkFreshness(root, config, gens);
    expect(unitOf(units, SIDECAR)).toMatchObject({ outcome: 'pass', findings: [] });
  });

  it("editing the sidecar's extensions fails", async () => {
    const x = readJson(SIDECAR);
    x.extensions.nameMap['color.text.default'] = `${x.extensions.nameMap['color.text.default']}-edited`;
    fs.writeFileSync(at(SIDECAR), `${JSON.stringify(x, null, 2)}\n`);
    expect(unitOf(await checkFreshness(root, config, gens), SIDECAR)).toMatchObject({
      outcome: 'fail',
      findings: [{ rule: 'core/stale-output', scope: 'core', stage: 'freshness', file: SIDECAR }],
    });
  });

  it("editing the sidecar's title fails", async () => {
    const x = readJson(SIDECAR);
    x.title = `${x.title}-edited`;
    fs.writeFileSync(at(SIDECAR), `${JSON.stringify(x, null, 2)}\n`);
    expect(unitOf(await checkFreshness(root, config, gens), SIDECAR)).toMatchObject({
      outcome: 'fail',
      findings: [{ rule: 'core/stale-output', scope: 'core', stage: 'freshness', file: SIDECAR }],
    });
  });

  it('a sidecar that is not a JSON object is one error unit (the build refuses it too)', async () => {
    fs.writeFileSync(at(SIDECAR), '[]');
    const units = await checkFreshness(root, config, gens);
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ unit: 'core:freshness', outcome: 'error' });
    expect(units[0]!.detail).toContain('is not a JSON object');
  });

  // An orphan the build removes (in dist/ by real path, with the kit's marker) says to rebuild; one it can't tell it
  // wrote is reported for a person to delete, since the build never will.
  it.each([
    ['/* Generated by izzy-ds from a test input. Do not edit. */\n:root {}\n', 'dist/fixture/fixture-c-light.css is no longer generated; run izzy-ds build'],
    [':root {}\n', "dist/fixture/fixture-c-light.css is listed in dist/registry.json but izzy-ds can't tell it wrote it; delete it if it's stale"],
  ])('an orphan fails: %j', async (contents, message) => {
    const registry = readJson(REGISTRY_PATH);
    registry.generated.web.push('dist/fixture/fixture-c-light.css');
    fs.writeFileSync(at(REGISTRY_PATH), `${JSON.stringify(registry, null, 2)}\n`);
    fs.writeFileSync(at('dist/fixture/fixture-c-light.css'), contents); // test input
    const units = await checkFreshness(root, config, gens);
    expect(unitOf(units, 'dist/fixture/fixture-c-light.css')).toMatchObject({
      outcome: 'fail',
      findings: [{ rule: 'core/orphaned-output', scope: 'core', stage: 'freshness', file: 'dist/fixture/fixture-c-light.css', message }],
    });
  });

  describe('plain files only', () => {
    const NOT_PLAIN = (p: string) => ({
      outcome: 'fail',
      findings: [{ rule: 'core/stale-output', scope: 'core', stage: 'freshness', file: p, message: `${p} is not a plain file (a symlink or a directory); run izzy-ds build` }],
    });
    for (const rel of ['dist/registry.json', SIDECAR, 'DESIGN.md']) {
      it(`a symlinked ${rel} fails even with identical bytes`, async () => {
        const copy = path.join(root, 'identical-copy');
        fs.copyFileSync(at(rel), copy);
        fs.rmSync(at(rel));
        fs.symlinkSync(copy, at(rel));
        expect(unitOf(await checkFreshness(root, config, gens), rel)).toMatchObject(NOT_PLAIN(rel));
      });
    }
    it('a symlinked directory above a generated file fails', async () => {
      fs.cpSync(at('dist/css'), at('css-copy'), { recursive: true });
      fs.rmSync(at('dist/css'), { recursive: true });
      fs.symlinkSync(at('css-copy'), at('dist/css'));
      expect(unitOf(await checkFreshness(root, config, gens), 'dist/css/aliases.css')).toMatchObject(NOT_PLAIN('dist/css/aliases.css'));
    });
    it('a directory where a file belongs fails that one file', async () => {
      fs.rmSync(at('dist/css/aliases.css'));
      fs.mkdirSync(at('dist/css/aliases.css'));
      const units = await checkFreshness(root, config, gens);
      expect(units).toHaveLength(8);
      expect(units.filter((u) => u.outcome !== 'pass').map((u) => u.unit)).toEqual(['core:freshness:dist/css/aliases.css']);
      expect(unitOf(units, 'dist/css/aliases.css')).toMatchObject(NOT_PLAIN('dist/css/aliases.css'));
    });
  });

  // A generator checked elsewhere (the spec index, the pseudo-locale) is run for its paths only: another check reports
  // its staleness, and the orphan check needs every produced path. Test inputs: the stub and its file.
  const elsewhere = (generate: Generator['generate']) => ({ name: 'elsewhere-stub', checkedElsewhere: true, generate: vi.fn(generate) }) satisfies Generator;
  const listInRegistry = (rel: string, text: string) => {
    const registry = readJson(REGISTRY_PATH);
    registry.generated.web.push(rel);
    fs.writeFileSync(at(REGISTRY_PATH), `${JSON.stringify(registry, null, 2)}\n`);
    fs.writeFileSync(at(rel), text);
  };

  it("never compares a checked-elsewhere generator's file, nor counts it as an orphan", async () => {
    const stub = elsewhere(async () => [{ path: 'dist/elsewhere.txt', contents: 'x\n' }]);
    // on disk with other bytes (stale), and listed as generated: without its paths it would read as an orphan
    listInRegistry('dist/elsewhere.txt', 'stale\n');
    const units = await checkFreshness(root, config, [...gens, stub]);
    expect(stub.generate).toHaveBeenCalledTimes(1);
    expect(units.map((u) => u.unit)).toEqual(EIGHT.map((p) => `core:freshness:${p}`));
    expect(units.filter((u) => u.outcome !== 'pass').map((u) => u.unit)).toEqual(['core:freshness:dist/registry.json']); // edited above
  });

  it('still names a real orphan beside a checked-elsewhere generator', async () => {
    const stub = elsewhere(async () => [{ path: 'dist/elsewhere.txt', contents: 'x\n' }]);
    listInRegistry('dist/fixture/fixture-c-light.css', ':root {}\n');
    const units = await checkFreshness(root, config, [...gens, stub]);
    expect(unitOf(units, 'dist/fixture/fixture-c-light.css')).toMatchObject({ outcome: 'fail', findings: [{ rule: 'core/orphaned-output' }] });
    expect(units.some((u) => u.unit === 'core:freshness:orphans')).toBe(false);
  });

  it("gives one error unit when a checked-elsewhere generator can't produce its paths", async () => {
    const stub = elsewhere(async () => {
      throw new Error('source catalog src/i18n/en.json does not exist'); // test input
    });
    expect(await checkFreshness(root, config, [...gens, stub])).toEqual([
      {
        unit: 'core:freshness', scope: 'core', stage: 'freshness', outcome: 'error', findings: [],
        detail: 'generator "elsewhere-stub": source catalog src/i18n/en.json does not exist',
      },
    ]);
  });

  it('invalid tokens make freshness not-run and the source check error', async () => {
    const file = at(RESOLVER_PATH);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"2025.10"', '"2025.07"'));
    expect(await checkFreshness(root, config, gens)).toEqual([
      { unit: 'core:freshness', scope: 'core', stage: 'freshness', outcome: 'not-run', findings: [], detail: SOURCE_INVALID },
    ]);
    const ctx: CoreCheckContext = { root, config, registry: null, specs: [], tier: 'pr', scope: { all: true } };
    expect((await tokenSourceCheck.run(ctx))[0]).toMatchObject({ unit: 'core:tokens:source', outcome: 'error' });
  });

  it('any other generation error is one error unit', async () => {
    const boom: Generator = { name: 'boom', generate: async () => { throw new Error('boom!'); } };
    expect(await checkFreshness(root, config, [boom])).toEqual([
      { unit: 'core:freshness', scope: 'core', stage: 'freshness', outcome: 'error', findings: [], detail: 'boom!' },
    ]);
  });

  it('writes nothing', async () => {
    fs.appendFileSync(at('dist/registry.json'), ' ');
    fs.rmSync(at('DESIGN.md'));
    const before = fs.readdirSync(root, { recursive: true }).sort();
    const mtime = fs.statSync(at('dist/registry.json')).mtimeMs;
    await checkFreshness(root, config, gens);
    expect(fs.readdirSync(root, { recursive: true }).sort()).toEqual(before);
    expect(fs.statSync(at('dist/registry.json')).mtimeMs).toBe(mtime);
  });

  it("in a consumer, covers only consumer-role generators, and fails closed on the home it can't verify yet", async () => {
    const consumerStub: Generator = { name: 'consumer-stub', roles: ['consumer'], generate: async () => [{ path: 'dist/consumer.txt', contents: 'x\n' }] };
    const consumer: Config = { ...config, role: 'consumer', outputs: [] };
    const all = [...gens, consumerStub];
    await runBuild(root, consumer, all);
    // PR #14 round 6 row 1: until Plan 3 Task 8's digest check, the mounted home is verified by nothing
    const unverified = {
      unit: 'core:freshness:home-artifact',
      scope: 'core',
      stage: 'freshness',
      outcome: 'error',
      findings: [],
      detail: "izzy-ds can't verify the home mounted in .izzy-ds/home yet (izzy-ds sync's digest check comes with the lifecycle release); until it can, a consumer's check doesn't pass",
    };
    expect(await checkFreshness(root, consumer, all)).toEqual([
      unverified,
      { unit: 'core:freshness:dist/consumer.txt', scope: 'core', stage: 'freshness', outcome: 'pass', findings: [] },
    ]);
    expect(await checkFreshness(root, consumer, gens)).toEqual([unverified]);
  });
});

describe('freshnessCheck', () => {
  it('is named freshness at the freshness stage and is listed in coreChecks', () => {
    expect([freshnessCheck.name, freshnessCheck.stage]).toEqual(['freshness', 'freshness']);
    expect(coreChecks).toContain(freshnessCheck);
  });
});
