import { describe, expect, it } from 'vitest';
import { CATALOG_BUILD_UNIT } from '../../../../src/adapters/ios/catalog/gate.js';
import { runIosSource } from '../../../../src/adapters/ios/source/run-source.js';
import type { CheckUnitResult } from '../../../../src/core/types.js';
import { ctx, deps, isChecker, isSwiftLint, repo, tools } from './support.js';

const FILES = {
  'ios/App/A.swift': '// test input\n',
  'ios/App/Localizable.xcstrings': '{"sourceLanguage":"en","strings":{"Hello":{}},"version":"1.0"}',
};
const GATE_UNIT: CheckUnitResult = { unit: 'ios:source:catalog:ios/App/Localizable.xcstrings', scope: 'ios', stage: 'source', outcome: 'pass', findings: [] };

function fakeGate(units: CheckUnitResult[] = [GATE_UNIT]) {
  const calls: unknown[] = [];
  return { calls, gate: async (c: unknown) => { calls.push(c); return units; } };
}

describe('runIosSource and the String Catalog gate', () => {
  it('edit never calls the gate', async () => {
    const root = await repo(FILES);
    const { exec } = tools();
    const g = fakeGate();
    const units = await runIosSource(ctx(root, { tier: 'edit', translations: ['ios/**/*.xcstrings'] }), deps(exec), { catalogGate: g.gate });
    expect(g.calls).toEqual([]);
    expect(units.map((u) => u.unit)).not.toContain(GATE_UNIT.unit);
  });

  for (const tier of ['pr', 'nightly'] as const) {
    it(`${tier} calls the gate once with the run's context and deps, and appends its units`, async () => {
      const root = await repo(FILES);
      const { exec } = tools();
      const g = fakeGate();
      const c = ctx(root, { tier, translations: ['ios/**/*.xcstrings'] });
      const d = deps(exec);
      const units = await runIosSource(c, d, { catalogGate: g.gate });
      expect(g.calls).toEqual([c]);
      expect(units.map((u) => u.unit)).toEqual(['ios:source:copy:ios/App/Localizable.xcstrings', 'ios:source:ios/App/A.swift', GATE_UNIT.unit]);
    });
  }

  it("the gate's units come through when the source tools fail, and the gate's refusal keeps its own text", async () => {
    const root = await repo(FILES);
    const { exec } = tools({ checker: () => ({ code: 2, stderr: 'izzy-ds-swift-check: boom\n' }) });
    const refusal: CheckUnitResult = { unit: CATALOG_BUILD_UNIT, scope: 'ios', stage: 'source', outcome: 'error', findings: [], detail: 'test input: the gate refused, with its command' };
    const g = fakeGate([refusal]);
    const units = await runIosSource(ctx(root, { tier: 'pr', translations: ['ios/**/*.xcstrings'] }), deps(exec), { catalogGate: g.gate });
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([
      ['ios:source:copy:ios/App/Localizable.xcstrings', 'pass'], ['ios:source:checker', 'error'], [CATALOG_BUILD_UNIT, 'error'],
    ]);
    expect(units[2]!.detail).toBe(refusal.detail);
  });

  it('by default pr runs the real gate: with the pinned packages not resolved it refuses with the command, and builds nothing', async () => {
    // test input: a project whose Package.resolved pins one remote package that is not checked out
    const root = await repo({
      ...FILES,
      'ios/App.xcodeproj/project.pbxproj': '// test input\n',
      'ios/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved': JSON.stringify({
        pins: [{ identity: 'swift-snapshot-testing', kind: 'remoteSourceControl', location: 'https://github.com/pointfreeco/swift-snapshot-testing', state: { revision: 'a'.repeat(40), version: '1.19.7' } }],
        version: 3,
      }),
    });
    const { exec, calls } = tools();
    const units = await runIosSource(ctx(root, { tier: 'pr', translations: ['ios/**/*.xcstrings'] }), deps(exec));
    const gate = units.find((u) => u.unit === CATALOG_BUILD_UNIT);
    expect(gate?.outcome).toBe('error');
    expect(gate?.detail).toContain('-resolvePackageDependencies');
    expect(calls.every((c) => isSwiftLint(c) || isChecker(c))).toBe(true);
  });

  it('off macOS the gate is not called either', async () => {
    const root = await repo(FILES);
    const { exec, calls } = tools();
    const g = fakeGate();
    const units = await runIosSource(ctx(root, { tier: 'pr', translations: ['ios/**/*.xcstrings'] }), deps(exec, { os: 'linux' }), { catalogGate: g.gate });
    expect(g.calls).toEqual([]);
    expect(calls).toEqual([]);
    expect(units.map((u) => u.outcome)).toEqual(['not-run']);
  });
});
