// What proves a Swift file was analysed (review codex-1, V01 V02 V03 V05): a file is `pass` only when this run proves
// it; when it can't, the file's unit is `error`. All file contents here are test inputs.
import { chmodSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runIosSource, SWIFTLINT_PATHS_UNIT } from '../../../../src/adapters/ios/source/run-source.js';
import { SWIFTLINT_BIN } from '../../../../src/adapters/ios/toolchain.js';
import { checkerAnswer, ctx, deps, isSwiftLint, lintFiles, repo, tools, violation } from './support.js';
import { limit } from '../../../helpers/limits.js';

const SWIFT = { 'ios/App/A.swift': '// test input\nlet a = 1\n', 'ios/App/B.swift': '// test input\nlet b = 1\n' };
const outcomes = (units: { unit: string; outcome: string }[]) => units.map((u) => [u.unit, u.outcome]);

describe('the checker must account for every file it was asked about (V02)', () => {
  it('a requested file with no usage entry makes the checker unit an error naming it', async () => {
    const root = await repo(SWIFT);
    const { exec } = tools({ checker: checkerAnswer((req) => ({ usage: Object.fromEntries(req.files.filter((f) => f !== 'ios/App/A.swift').map((f) => [f, []])) })) });
    const units = await runIosSource(ctx(root), deps(exec));
    expect(outcomes(units)).toEqual([['ios:source:checker', 'error']]);
    expect(units[0]!.detail).toContain('ios/App/A.swift');
  });

  it('an entry with an empty list is a checked file with no token', async () => {
    const root = await repo(SWIFT);
    const { exec } = tools({ checker: checkerAnswer((req) => ({ usage: Object.fromEntries(req.files.map((f) => [f, []])) })) });
    expect(outcomes(await runIosSource(ctx(root), deps(exec)))).toEqual([['ios:source:ios/App/A.swift', 'pass'], ['ios:source:ios/App/B.swift', 'pass']]);
  });
});

describe('SwiftLint: files it can skip without saying so are found before the run (V01)', () => {
  // evidence/codex-1/V01-swiftlint-probes.txt: a missing file is exit 0 with `[]` and nothing on stderr; an unreadable
  // one and one that is not UTF-8 are exit 0 with a stderr line; an empty file is linted like any other.
  it('a file that vanishes between the checker and SwiftLint is an error unit, never pass', async () => {
    const root = await repo(SWIFT);
    const { exec, calls } = tools({
      checker: (c) => {
        unlinkSync(path.join(root, 'ios/App/A.swift')); // gone after the checker read it
        return checkerAnswer()(c);
      },
    });
    const units = await runIosSource(ctx(root), deps(exec));
    expect(outcomes(units)).toEqual([['ios:source:ios/App/A.swift', 'error'], ['ios:source:ios/App/B.swift', 'pass']]);
    expect(units[0]!.detail).toContain('changed during the check; run it again');
    expect(calls.filter((c) => isSwiftLint(c) && c.args[0] === 'lint').flatMap(lintFiles)).toEqual(['ios/App/A.swift', 'ios/App/B.swift']);
  });

  it('a file rewritten while SwiftLint runs is an error unit, never pass', async () => {
    const root = await repo(SWIFT);
    const { exec } = tools({
      lint: () => {
        writeFileSync(path.join(root, 'ios/App/B.swift'), '// test input\nlet b = 22\n');
        return { stdout: '[\n\n]\n' };
      },
    });
    const units = await runIosSource(ctx(root), deps(exec));
    expect(outcomes(units)).toEqual([['ios:source:ios/App/A.swift', 'pass'], ['ios:source:ios/App/B.swift', 'error']]);
    expect(units[1]!.detail).toContain('changed during the check; run it again');
  });

  it('an unreadable file and one that is not UTF-8 are error units before any tool runs, and the rest still run', async () => {
    const root = await repo({ ...SWIFT, 'ios/App/C.swift': '// test input\n' });
    writeFileSync(path.join(root, 'ios/App/B.swift'), Buffer.from([0x6c, 0x65, 0x74, 0x20, 0xff, 0xfe, 0x0a])); // test input: not UTF-8
    chmodSync(path.join(root, 'ios/App/C.swift'), 0o000);
    try {
      const { exec, calls } = tools();
      const units = await runIosSource(ctx(root), deps(exec));
      // the checker unit: it judged A.swift without B and C as context (review codex-2, W02)
      expect(outcomes(units)).toEqual([['ios:source:checker', 'error'], ['ios:source:ios/App/A.swift', 'pass'], ['ios:source:ios/App/B.swift', 'error'], ['ios:source:ios/App/C.swift', 'error']]);
      expect(units[2]!.detail).toContain('not valid UTF-8');
      expect(units[3]!.detail).toContain('could not be read');
      expect(calls.filter((c) => isSwiftLint(c) && c.args[0] === 'lint').flatMap(lintFiles)).toEqual(['ios/App/A.swift']);
      const request = JSON.parse(calls.find((c) => !isSwiftLint(c))!.opts.input!) as { files: string[] };
      expect(request.files).toEqual(['ios/App/A.swift']);
    } finally {
      chmodSync(path.join(root, 'ios/App/C.swift'), 0o600);
    }
  });

  it('an empty file is linted and checked like any other', async () => {
    const root = await repo({ ...SWIFT, 'ios/App/Empty.swift': '' });
    const { exec } = tools();
    expect(outcomes(await runIosSource(ctx(root), deps(exec)))).toContainEqual(['ios:source:ios/App/Empty.swift', 'pass']);
  });
});

describe("SwiftLint's report is accepted only for the chunk that produced it (V05)", () => {
  it("a chunk-one report naming chunk two's only file: the path error, and no pass for chunk one's files", async () => {
    const files = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`ios/App/F${String(i).padStart(3, '0')}.swift`, '// test input\n']));
    const root = await repo(files);
    const { exec } = tools({
      lint: (c) => (lintFiles(c).length === 200
        ? { code: 2, stdout: JSON.stringify([violation(root, 'ios/App/F200.swift', 1, 'izzy_ds_raw_padding')]) }
        : { stdout: '[\n\n]\n' }),
    });
    const units = await runIosSource(ctx(root), deps(exec));
    const byUnit = new Map(units.map((u) => [u.unit, u]));
    expect(byUnit.get(SWIFTLINT_PATHS_UNIT)?.outcome).toBe('error');
    expect(byUnit.get('ios:source:ios/App/F000.swift')?.outcome).toBe('error');
    expect(byUnit.get('ios:source:ios/App/F199.swift')?.outcome).toBe('error');
    expect(byUnit.get('ios:source:ios/App/F200.swift')).toMatchObject({ outcome: 'pass', findings: [] });
  }, limit(30_000)); // 201 files written and read: about 2.5 s alone, more under the shared machine's load
});

describe('SwiftLint is the pinned executable before every lint run (V08)', () => {
  it('a binary replaced after the version probe is refused before the lint spawn', async () => {
    const root = await repo(SWIFT);
    const { exec, calls } = tools({
      version: () => {
        writeFileSync(path.join(root, SWIFTLINT_BIN), 'test input: a replaced binary');
        return { stdout: '0.65.1\n' };
      },
    });
    const units = await runIosSource(ctx(root), deps(exec));
    expect(outcomes(units)).toEqual([['ios:source:swiftlint', 'error']]);
    expect(units[0]!.detail).toContain('is not the SwiftLint 0.65.1 izzy-ds pinned');
    expect(calls.filter((c) => isSwiftLint(c) && c.args[0] === 'lint')).toHaveLength(0);
  });
});

describe("SwiftLint's streams are read as they are (V03)", () => {
  it('exit 0 with blank stdout is an error, not an empty list', async () => {
    const root = await repo(SWIFT);
    const { exec } = tools({ lint: () => ({ stdout: '' }) });
    expect(outcomes(await runIosSource(ctx(root), deps(exec)))).toEqual([['ios:source:swiftlint', 'error']]);
  });

  it('exit 0 with whitespace-only stderr is an error', async () => {
    const root = await repo(SWIFT);
    const { exec } = tools({ lint: () => ({ stdout: '[\n\n]\n', stderr: ' \n' }) });
    expect(outcomes(await runIosSource(ctx(root), deps(exec)))).toEqual([['ios:source:swiftlint', 'error']]);
  });
});
