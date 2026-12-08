// Expected-output tests. The fixture is test/fixtures/tokens/basic: test inputs, not a real brand.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { coreChecks } from '../../src/check/core-checks.js';
import { loadConfig } from '../../src/core/config.js';
import type { CoreCheckContext } from '../../src/core/seams.js';
import { EXPECTED_DIR, compareExpected, expectedOutputCheck, loadExpectedCases, type ExpectedCase } from '../../src/tokens/expected-output.js';
import { KitFileError } from '../../src/tokens/errors.js';
import { loadTokenSource } from '../../src/tokens/resolve.js';
import { copyFixture } from '../helpers/tokens-fixture.js';

let root: string;
beforeEach(async () => {
  root = await copyFixture('basic');
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const dir = (): string => path.join(root, EXPECTED_DIR);
const readCore = (): { version: number; cases: { brand: string; appearance: string; tokens: Record<string, unknown> }[] } =>
  JSON.parse(fs.readFileSync(path.join(dir(), 'core.json'), 'utf8'));
const writeJson = (name: string, v: unknown): void => fs.writeFileSync(path.join(dir(), name), JSON.stringify(v, null, 2));

async function run(cases?: ExpectedCase[]) {
  const { set } = await loadTokenSource(root);
  return compareExpected(set, cases ?? (await loadExpectedCases(root)));
}
async function contextFor(): Promise<CoreCheckContext> {
  return { root, config: await loadConfig(root), registry: null, specs: [], tier: 'pr', scope: { all: true } };
}
const byUnit = (units: Awaited<ReturnType<typeof run>>, id: string) => units.find((u) => u.unit === id)!;

describe('expected output', () => {
  it('the fixture passes in all four permutations', async () => {
    const units = await run();
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([
      ['core:expected:fixture-a/light', 'pass'],
      ['core:expected:fixture-a/dark', 'pass'],
      ['core:expected:fixture-b/light', 'pass'],
      ['core:expected:fixture-b/dark', 'pass'],
    ]);
  });

  it('a changed expectation fails', async () => {
    const c = readCore();
    c.cases[0]!.tokens['color.text.default'] = '#333334';
    writeJson('core.json', c);
    const u = byUnit(await run(), 'core:expected:fixture-a/light');
    expect(u.outcome).toBe('fail');
    expect(u.findings).toHaveLength(1);
    expect(u.findings[0]).toMatchObject({
      rule: 'core/expected-output',
      file: 'tokens/tests/core.json',
      symbol: 'fixture-a/light',
      snippet: 'color.text.default',
      message: 'color.text.default in fixture-a/light is #333333, expected #333334',
    });
  });

  it('a dimension expectation compares DTCG values', async () => {
    const c = readCore();
    c.cases[0]!.tokens['space.inline.md'] = { value: 12, unit: 'px' }; // key order differs on purpose
    writeJson('core.json', c);
    expect(byUnit(await run(), 'core:expected:fixture-a/light').outcome).toBe('pass');
    c.cases[0]!.tokens['space.inline.md'] = { unit: 'px', value: 13 };
    writeJson('core.json', c);
    const u = byUnit(await run(), 'core:expected:fixture-a/light');
    expect(u.findings[0]!.message).toBe('space.inline.md in fixture-a/light is {"value":12,"unit":"px"}, expected {"unit":"px","value":13}');
  });

  it('an unknown token fails', async () => {
    const c = readCore();
    c.cases[0]!.tokens['color.nope.here'] = '#000000';
    writeJson('core.json', c);
    const u = byUnit(await run(), 'core:expected:fixture-a/light');
    expect(u.outcome).toBe('fail');
    expect(u.findings[0]!.snippet).toBe('color.nope.here');
  });

  it('an unknown brand fails', async () => {
    const c = readCore();
    c.cases.push({ brand: 'ghost', appearance: 'light', tokens: { 'color.text.default': '#000000' } });
    writeJson('core.json', c);
    const units = await run();
    const u = byUnit(units, 'core:expected:ghost/light');
    expect(u.outcome).toBe('fail');
    expect(u.findings[0]!.message).toBe('tokens/tests/core.json tests unknown permutation ghost/light');
    expect(units.filter((x) => x.outcome === 'pass')).toHaveLength(4);
  });

  it('a permutation without a case is not-run', async () => {
    const c = readCore();
    c.cases = c.cases.filter((x) => !(x.brand === 'fixture-b' && x.appearance === 'dark'));
    writeJson('core.json', c);
    const u = byUnit(await run(), 'core:expected:fixture-b/dark');
    expect(u.outcome).toBe('not-run');
    expect(u.detail).toBe('no expected-output test for fixture-b/dark');
  });

  it('cases for one permutation merge', async () => {
    const c = readCore();
    const moved = c.cases[0]!.tokens['color.surface.default'];
    delete c.cases[0]!.tokens['color.surface.default'];
    writeJson('core.json', c);
    writeJson('extra.json', { version: 1, cases: [{ brand: 'fixture-a', appearance: 'light', tokens: { 'color.surface.default': moved } }] });
    const units = await run();
    expect(units.filter((u) => u.unit === 'core:expected:fixture-a/light')).toHaveLength(1);
    expect(byUnit(units, 'core:expected:fixture-a/light').outcome).toBe('pass');
  });

  it('a token pinned twice in one permutation fails', async () => {
    writeJson('extra.json', { version: 1, cases: [{ brand: 'fixture-a', appearance: 'light', tokens: { 'color.text.default': '#333333' } }] });
    const u = byUnit(await run(), 'core:expected:fixture-a/light');
    expect(u.outcome).toBe('fail');
    expect(u.findings.map((f) => f.message)).toEqual(['color.text.default in fixture-a/light is pinned more than once']);
  });

  it('an invalid file is one error unit naming the file and field', async () => {
    writeJson('core.json', { version: 1, cases: [] });
    const units = await expectedOutputCheck.run(await contextFor());
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ unit: 'core:expected', outcome: 'error' });
    expect(units[0]!.detail!.startsWith('tokens/tests/core.json: ')).toBe(true);
    await expect(loadExpectedCases(root)).rejects.toBeInstanceOf(KitFileError);
  });

  it('no tests directory gives four not-run units', async () => {
    fs.rmSync(dir(), { recursive: true });
    expect(await loadExpectedCases(root)).toEqual([]);
    const units = await expectedOutputCheck.run(await contextFor());
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([
      ['core:expected:fixture-a/light', 'not-run'],
      ['core:expected:fixture-a/dark', 'not-run'],
      ['core:expected:fixture-b/light', 'not-run'],
      ['core:expected:fixture-b/dark', 'not-run'],
    ]);
  });

  it('is listed in coreChecks', () => {
    expect(coreChecks).toContain(expectedOutputCheck);
  });
});
