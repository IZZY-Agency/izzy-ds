// A SwiftLint violation is placed on the file it names, whatever Unicode form its reported path takes (review codex-2,
// W04, refuted: Node's fs/promises realpath returns the on-disk spelling for either form on APFS,
// evidence/codex-2/W04-realpath-probe.txt in the ios-source ledger; these tests pin that). Names use escapes:
// \u00C9 is the precomposed letter (NFC), E\u0301 the same letter decomposed (NFD). All contents are test inputs.
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runIosSource } from '../../../../src/adapters/ios/source/run-source.js';
import { ctx, deps, repo, tools } from './support.js';
import { onMac } from '../../../helpers/mac-only.js';

const NFC = 'ios/App/\u00C9cran.swift';
const NFD = 'ios/App/E\u0301cran.swift';
const SWIFT = '// test input\nlet t = Text(verbatim: "x")\n';

// macOS only: the two spellings are one file on APFS, which ignores the Unicode form of a name. On a file system that
// does not (ext4 on the Linux runners), they are two different names, the reported one names no file, and there is
// nothing to place; the stage runs SwiftLint on macOS alone.
describe.runIf(onMac())('a violation whose path SwiftLint spells in the other Unicode form (W04)', () => {
  for (const [onDisk, reported] of [[NFD, NFC], [NFC, NFD]] as const) {
    it(`${onDisk === NFD ? 'decomposed on disk, reported precomposed' : 'precomposed on disk, reported decomposed'}: placed on the file`, async () => {
      const root = await repo({ [onDisk]: SWIFT, 'ios/App/Other.swift': '// test input\nlet a = 1\n' });
      const { exec } = tools({
        lint: () => ({ code: 2, stdout: JSON.stringify([{ character: 9, file: path.join(root, reported), line: 2, reason: 'test input reason', rule_id: 'izzy_ds_text_verbatim', severity: 'Error', type: 'x' }]) }),
      });
      const units = await runIosSource(ctx(root), deps(exec));
      expect(new Map(units.map((u) => [u.unit, u.outcome]))).toEqual(new Map([[`ios:source:${onDisk}`, 'fail'], ['ios:source:ios/App/Other.swift', 'pass']]));
      expect(units.find((u) => u.unit === `ios:source:${onDisk}`)!.findings).toMatchObject([{ file: onDisk, line: 2, rule: 'ios/lint-text-verbatim', snippet: 'let t = Text(verbatim: "x")' }]);
    });
  }
});

