// A failure in one part of the source stage costs only that part's units (review codex-1 V10, V17). Contents are test inputs.
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runIosSource } from '../../../../src/adapters/ios/source/run-source.js';
import { SWIFTLINT_CONFIG } from '../../../../src/adapters/ios/source/swiftlint.js';
import { IosToolError } from '../../../../src/adapters/ios/toolchain.js';
import { UnsafePathError } from '../../../../src/core/safe-fs.js';
import { ctx, deps, isSwiftLint, repo, tools, violation } from './support.js';

const FILES = {
  'ios/App/A.swift': '// test input\nlet a = 1\n',
  'ios/App/Localizable.xcstrings': '{"sourceLanguage":"en","strings":{"Hello":{}},"version":"1.0"}',
};
const outcomes = (units: { unit: string; outcome: string }[]) => units.map((u) => [u.unit, u.outcome]);
const GATE = [{ unit: 'ios:source:catalog-build', scope: 'ios' as const, stage: 'source' as const, outcome: 'pass' as const, findings: [] }];

describe("SwiftLint's config can't be written (V10)", () => {
  const cases: [string, (root: string) => void][] = [
    ['a link at the config path', (root) => {
      mkdirSync(path.join(root, path.dirname(SWIFTLINT_CONFIG)), { recursive: true });
      writeFileSync(path.join(root, 'other.yml'), 'x');
      symlinkSync(path.join(root, 'other.yml'), path.join(root, SWIFTLINT_CONFIG));
    }],
    ['a link at a folder on its way, to a folder inside the repository', (root) => {
      mkdirSync(path.join(root, 'elsewhere'), { recursive: true });
      mkdirSync(path.join(root, '.izzy-ds'), { recursive: true });
      symlinkSync('../elsewhere', path.join(root, '.izzy-ds/cache'));
    }],
    ['an unwritable folder', (root) => {
      mkdirSync(path.join(root, path.dirname(SWIFTLINT_CONFIG)), { recursive: true });
      chmodSync(path.join(root, path.dirname(SWIFTLINT_CONFIG)), 0o555);
    }],
  ];
  for (const [what, arrange] of cases) {
    it(`${what}: an ios:source:swiftlint error, the copy units stay and the gate still runs`, async () => {
      const root = await repo(FILES);
      arrange(root);
      try {
        const { exec, calls } = tools();
        let gateRan = false;
        const units = await runIosSource(ctx(root, { tier: 'pr', translations: ['ios/**/*.xcstrings'] }), deps(exec), {
          catalogGate: async () => { gateRan = true; return GATE; },
        });
        expect(outcomes(units)).toEqual([
          ['ios:source:copy:ios/App/Localizable.xcstrings', 'pass'], ['ios:source:swiftlint', 'error'], ['ios:source:catalog-build', 'pass'],
        ]);
        expect(units[1]!.detail).toContain(SWIFTLINT_CONFIG);
        expect(gateRan).toBe(true);
        expect(calls.filter((c) => isSwiftLint(c) && c.args[0] === 'lint')).toHaveLength(0);
      } finally {
        chmodSync(path.join(root, '.izzy-ds'), 0o755);
        try { chmodSync(path.join(root, path.dirname(SWIFTLINT_CONFIG)), 0o755); } catch { /* not made in this case */ }
      }
    });
  }
});

describe('a gate that rejects (V17)', () => {
  it('becomes a catalog-build error beside the Swift and copy units already collected', async () => {
    const root = await repo({ ...FILES, 'ios/App/Localizable.xcstrings': '{"sourceLanguage":"en","strings":{"Welcome!":{}},"version":"1.0"}' });
    const { exec } = tools({ lint: () => ({ code: 2, stdout: JSON.stringify([violation(root, 'ios/App/A.swift', 2, 'izzy_ds_text_verbatim')]) }) });
    const err = Object.assign(new Error("EACCES: permission denied, open 'ios/App/Localizable.xcstrings'"), { code: 'EACCES' });
    const units = await runIosSource(ctx(root, { tier: 'nightly', translations: ['ios/**/*.xcstrings'] }), deps(exec), {
      catalogGate: async () => { throw err; },
    });
    expect(outcomes(units)).toEqual([
      ['ios:source:copy:ios/App/Localizable.xcstrings', 'fail'], ['ios:source:ios/App/A.swift', 'fail'], ['ios:source:catalog-build', 'error'],
    ]);
    expect(units[2]!.detail).toContain('EACCES');
  });
});

describe('only an operational gate failure becomes a unit (W10)', () => {
  const run = async (reject: () => unknown) => {
    const root = await repo(FILES);
    const { exec } = tools();
    return runIosSource(ctx(root, { tier: 'pr', translations: ['ios/**/*.xcstrings'] }), deps(exec), {
      catalogGate: async () => { throw reject(); },
    });
  };

  it('an IosToolError is a catalog-build error unit', async () => {
    const units = await run(() => new IosToolError('xcode', 'test input: xcodebuild was not found'));
    expect(outcomes(units).at(-1)).toEqual(['ios:source:catalog-build', 'error']);
    expect(units.at(-1)!.detail).toContain('xcodebuild was not found');
  });

  it("an UnsafePathError (safe-fs refusing a link where the gate writes its sync folder) is a catalog-build error unit", async () => {
    const units = await run(() => new UnsafePathError('.izzy-ds/cache/ios/catalog-sync', 'test input: is a symlink'));
    expect(outcomes(units).at(-1)).toEqual(['ios:source:catalog-build', 'error']);
  });

  it('a TypeError (a bug) propagates as itself', async () => {
    const bug = new TypeError("test input: Cannot read properties of undefined (reading 'strings')");
    await expect(run(() => bug)).rejects.toBe(bug);
  });

  it('an error with no system code propagates as itself', async () => {
    const bug = new Error('test input: unexpected');
    await expect(run(() => bug)).rejects.toBe(bug);
  });

  for (const [what, value] of [['null', null], ['a string', 'test input'], ['an object', { code: 'EACCES' }]] as const) {
    it(`a rejection with ${what} propagates as an error that says so, with the value as its cause`, async () => {
      const err = await run(() => value).then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toContain('not an error');
      expect((err as Error).cause).toBe(value);
    });
  }
});
