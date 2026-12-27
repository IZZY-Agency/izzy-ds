// Review codex-2 of PR #110: W01 (a file saved after its own chunk), W02 (a refused file is context the checker did not
// have), W07 (the path hashed is the path spawned), W08 (a SwiftLint config failure keeps the units already known). All file contents are test inputs.
import { chmodSync, cpSync, mkdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runIosSource } from '../../../../src/adapters/ios/source/run-source.js';
import { SWIFTLINT_CONFIG } from '../../../../src/adapters/ios/source/swiftlint.js';
import { SWIFTLINT_BIN } from '../../../../src/adapters/ios/toolchain.js';
import { ctx, deps, isChecker, isSwiftLint, lintFiles, repo, tools } from './support.js';
import { limit } from '../../../helpers/limits.js';

const outcomes = (units: { unit: string; outcome: string }[]) => units.map((u) => [u.unit, u.outcome]);

describe('a file saved after its own SwiftLint chunk is never pass (W01)', () => {
  it('the first file, saved while the second chunk runs: error, changed during the check', async () => {
    const files = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`ios/App/F${String(i).padStart(3, '0')}.swift`, '// test input\n']));
    const root = await repo(files);
    const { exec } = tools({
      lint: (c) => {
        if (lintFiles(c).length === 1) writeFileSync(path.join(root, 'ios/App/F000.swift'), '// test input: saved again\n');
        return { stdout: '[\n\n]\n' };
      },
    });
    const units = await runIosSource(ctx(root), deps(exec));
    const byUnit = new Map(units.map((u) => [u.unit, u]));
    expect(byUnit.get('ios:source:ios/App/F000.swift')).toMatchObject({ outcome: 'error' });
    expect(byUnit.get('ios:source:ios/App/F000.swift')!.detail).toContain('changed during the check; run it again');
    expect(byUnit.get('ios:source:ios/App/F001.swift')?.outcome).toBe('pass');
    expect(byUnit.get('ios:source:ios/App/F200.swift')?.outcome).toBe('pass');
  }, limit(30_000)); // 201 files written and read: a few seconds under the shared machine's load
});

describe('a refused Swift file is context the checker judged the others without (W02)', () => {
  it("an unreadable file that defines a value: its own error, a checker error naming it, the other file's unit as judged", async () => {
    const root = await repo({
      'ios/App/Sizes.swift': 'import SwiftUI\nfunc cardWidth() -> CGFloat { 12 }\n',
      'ios/App/Card.swift': 'import SwiftUI\nlet card = Text("x").frame(width: cardWidth())\n',
    });
    chmodSync(path.join(root, 'ios/App/Sizes.swift'), 0o000);
    try {
      const { exec, calls } = tools();
      const units = await runIosSource(ctx(root), deps(exec));
      expect(outcomes(units)).toEqual([
        ['ios:source:checker', 'error'], ['ios:source:ios/App/Card.swift', 'pass'], ['ios:source:ios/App/Sizes.swift', 'error'],
      ]);
      expect(units[0]!.detail).toContain('ios/App/Sizes.swift');
      expect(units[0]!.detail).toContain('could not be followed');
      const request = JSON.parse(calls.find(isChecker)!.opts.input!) as { files: string[]; contextFiles: string[] };
      expect(request.contextFiles).toEqual(['ios/App/Card.swift']);
    } finally {
      chmodSync(path.join(root, 'ios/App/Sizes.swift'), 0o600);
    }
  });

  it('nothing refused: no checker unit', async () => {
    const root = await repo({ 'ios/App/A.swift': '// test input\nlet a = 1\n' });
    const { exec } = tools();
    expect(outcomes(await runIosSource(ctx(root), deps(exec)))).toEqual([['ios:source:ios/App/A.swift', 'pass']]);
  });
});

describe("a SwiftLint config that can't be written keeps the units already known (W08)", () => {
  it('a linked source and a refused source keep their errors beside the SwiftLint error', async () => {
    const root = await repo({
      'ios/App/A.swift': '// test input\nlet a = 1\n',
      'ios/App/Bad.swift': '// test input\n',
      'elsewhere/Linked.swift': '// test input\nlet l = 1\n',
    });
    writeFileSync(path.join(root, 'ios/App/Bad.swift'), Buffer.from([0x6c, 0x65, 0x74, 0x20, 0xff, 0x0a])); // test input: not UTF-8
    symlinkSync('../../elsewhere/Linked.swift', path.join(root, 'ios/App/Linked.swift'));
    mkdirSync(path.join(root, path.dirname(SWIFTLINT_CONFIG)), { recursive: true });
    chmodSync(path.join(root, path.dirname(SWIFTLINT_CONFIG)), 0o555);
    try {
      const { exec, calls } = tools();
      const units = await runIosSource(ctx(root), deps(exec));
      expect(outcomes(units)).toEqual([
        ['ios:source:swiftlint', 'error'], ['ios:source:checker', 'error'], ['ios:source:ios/App/Bad.swift', 'error'], ['ios:source:link:ios/App/Linked.swift', 'error'],
      ]);
      expect(units[0]!.detail).toContain(SWIFTLINT_CONFIG);
      expect(units[2]!.detail).toContain('not valid UTF-8');
      expect(units[3]!.detail).toContain('symbolic link');
      expect(calls.filter((c) => isSwiftLint(c) && c.args[0] === 'lint')).toHaveLength(0);
    } finally {
      chmodSync(path.join(root, path.dirname(SWIFTLINT_CONFIG)), 0o755);
    }
  });
});

describe('the SwiftLint that was hashed is the one spawned (W07)', () => {
  it('a linked build folder retargeted after the version probe: the lint run spawns the path hashed just before it', async () => {
    const root = await repo({ 'ios/App/A.swift': '// test input\nlet a = 1\n' });
    const tools_ = path.join(root, '.izzy-ds/ios/tools');
    // test input: two identical builds of the fake binary, `.build` a link to the first
    renameSync(path.join(tools_, '.build'), path.join(tools_, 'build-a'));
    cpSync(path.join(tools_, 'build-a'), path.join(tools_, 'build-b'), { recursive: true });
    symlinkSync('build-a', path.join(tools_, '.build'));
    const inBuild = (dir: string) => realpathSync(path.join(tools_, dir, path.relative('.izzy-ds/ios/tools/.build', SWIFTLINT_BIN)));
    const { exec, calls } = tools({
      version: () => {
        // the link now leads to the second build, and the first is gone
        renameSync(path.join(tools_, '.build'), path.join(tools_, 'old-link'));
        symlinkSync('build-b', path.join(tools_, '.build'));
        renameSync(path.join(tools_, 'build-a'), path.join(tools_, 'gone-a'));
        return { stdout: '0.65.1\n' };
      },
    });
    const a = inBuild('build-a');
    const units = await runIosSource(ctx(root), deps(exec));
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([['ios:source:ios/App/A.swift', 'pass']]);
    const spawned = calls.filter(isSwiftLint).map((c) => [c.args[0], c.file]);
    expect(spawned).toEqual([['version', a], ['lint', inBuild('build-b')]]);
  });
});
