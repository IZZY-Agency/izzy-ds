// Scope names and discovered files compared as the files they are (review codex-1 V06), and linked Swift sources
// (V07). File names are written with escapes: \u00C9 is the precomposed letter (NFC), E\u0301 the same letter decomposed (NFD).
import { mkdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { iosCopyUnits } from '../../../../src/adapters/ios/source/copy.js';
import { runIosSource } from '../../../../src/adapters/ios/source/run-source.js';
import { formsAreOne } from '../../../support/unicode.js';
import { ctx, deps, isSwiftLint, lintFiles, repo, tools } from './support.js';

const NFC = 'ios/App/\u00C9cran.swift';
const NFD = 'ios/App/E\u0301cran.swift';
const CAT_NFC = 'ios/App/\u00C9cran.xcstrings';
const CAT_NFD = 'ios/App/E\u0301cran.xcstrings';
const SWIFT = '// test input\nlet a = 1\n';
const CATALOG = '{"sourceLanguage":"en","strings":{"Hello":{}},"version":"1.0"}';
const outcomes = (units: { unit: string; outcome: string }[]) => units.map((u) => [u.unit, u.outcome]);

// Where the file system finds a name by either form (macOS); on a volume that keeps the two apart, the scope names a file that is
// not there, and the listed one is another (issue #277).
const one = formsAreOne();
describe('a scope name and a discovered file are one file in either Unicode form, where the file system says so (V06)', () => {
  for (const [onDisk, inScope] of [[NFD, NFC], [NFC, NFD]] as const) {
    it(`${onDisk === NFD ? 'decomposed on disk, precomposed in scope' : 'precomposed on disk, decomposed in scope'}: ${one ? 'checked under the on-disk spelling' : 'another file, not checked'}`, async () => {
      const root = await repo({ [onDisk]: SWIFT, 'ios/App/Other.swift': SWIFT });
      const { exec, calls } = tools();
      const units = await runIosSource(ctx(root, { scope: { all: false, files: [inScope], components: [] } }), deps(exec));
      expect(outcomes(units)).toEqual(one ? [[`ios:source:${onDisk}`, 'pass']] : []);
      expect(calls.filter((c) => isSwiftLint(c) && c.args[0] === 'lint').flatMap(lintFiles)).toEqual(one ? [onDisk] : []);
    });
  }

  for (const [onDisk, inScope] of [[CAT_NFD, CAT_NFC], [CAT_NFC, CAT_NFD]] as const) {
    it(`a scoped catalog ${onDisk === CAT_NFD ? 'decomposed on disk' : 'precomposed on disk'} is ${one ? 'checked' : 'another file, not checked'}`, async () => {
      const root = await repo({ [onDisk]: CATALOG });
      const { units } = await iosCopyUnits(ctx(root, { scope: { all: false, files: [inScope], components: [] }, translations: ['ios/**/*.xcstrings'] }));
      expect(units.map((u) => u.unit)).toEqual(one ? [expect.stringContaining(onDisk)] : []);
    });
  }
});

describe('a linked Swift source is an error unit, never followed (V07)', () => {
  it('a link the source globs match', async () => {
    const root = await repo({ 'ios/Shared/Real.swift': SWIFT, 'ios/App/B.swift': SWIFT });
    symlinkSync('../Shared/Real.swift', path.join(root, 'ios/App/A.swift'));
    const { exec, calls } = tools();
    const units = await runIosSource(ctx(root), deps(exec));
    expect(outcomes(units)).toEqual([['ios:source:ios/App/B.swift', 'pass'], ['ios:source:ios/Shared/Real.swift', 'pass'], ['ios:source:link:ios/App/A.swift', 'error']]);
    expect(units[2]!.detail).toContain('symbolic link');
    expect(calls.filter((c) => isSwiftLint(c) && c.args[0] === 'lint').flatMap(lintFiles)).not.toContain('ios/App/A.swift');
  });

  it('a file named in the scope under a linked folder: the folder is said (issue #291)', async () => {
    const root = await repo({ 'elsewhere/Real.swift': SWIFT });
    mkdirSync(path.join(root, 'ios'), { recursive: true });
    symlinkSync('../elsewhere', path.join(root, 'ios/App'));
    const { exec } = tools();
    const units = await runIosSource(ctx(root, { scope: { all: false, files: ['ios/App/Real.swift'], components: [] } }), deps(exec));
    expect(outcomes(units)).toEqual([['ios:source:link:ios/App', 'error']]);
    expect(units[0]!.detail).toContain('symbolic link');
  });

  it('a link to a file outside the repository is reported and not followed', async () => {
    const root = await repo({ 'ios/App/B.swift': SWIFT });
    symlinkSync('/etc/hosts', path.join(root, 'ios/App/Hosts.swift'));
    const { exec } = tools();
    const units = await runIosSource(ctx(root), deps(exec));
    expect(outcomes(units)).toEqual([['ios:source:ios/App/B.swift', 'pass'], ['ios:source:link:ios/App/Hosts.swift', 'error']]);
  });
});
